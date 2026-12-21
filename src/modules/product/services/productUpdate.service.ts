import type { UploadedFile } from '../../../types/upload.types';
import { OperationStatus } from '@prisma/client';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { createAuditLog } from '../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import type { BolmaProductListing } from '../../bolma/types/bolma.product.types';
import type { BolmaPublicationDTO } from '../../bolma/schemas/bolma.schema';
import { mapProductResponse } from '../mappers/productMapper';
import { ProductRepository } from '../repositories/productRepository';
import type {
    CreateProductDTO,
    ProductListingCreationDTO,
    ProductListingEdit,
    RetryProductListingDTO,
    RetryProductListingUpdateDTO,
    UpdateProductDetailsDTO,
    UpdateProductDTO,
} from '../types/product.request.types';
import type { ProductResponse } from '../types/product.response.types';
import type { ProductRecord, ProductListingUpdate, ProductUpdateOptions } from '../types/product.types';
import { storeProductImages } from '../uploads/product.upload';
import { ProductBolmaService } from './productBolma.service';
import { ProductListingService } from './productListing.service';
import { ProductService } from './product.service';

export class ProductUpdateService {
    static async updateProduct(
        productId: string,
        productData: UpdateProductDTO,
        files: UploadedFile[] = [],
        { listingChanges = [], listingCreation, bolmaPublication, userId }: ProductListingEdit & { userId?: string } = {},
    ): Promise<ProductResponse> {
        const record = await ProductService.getProductRecord(productId);
        this.ensureProductEditable(record, productData, Boolean(userId));

        const managed = !record.isLegacy && record.isManagedByBehemot;
        const added = managed ? productData.productFitments?.filter(({ id }) => !id) ?? [] : [];
        if ((added.length || listingCreation || bolmaPublication) && (!managed || !userId)) {
            throw new AppError(ErrorNames.FORBIDDEN, 403, 'Dodawanie ofert wymaga produktu zarządzanego przez Behemota i uprawnień do integracji.');
        }
        if (listingCreation && !added.length) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Szkice można utworzyć tylko dla nowych dopasowań.');
        }

        const integrations = added.length ? await ProductListingService.prepareDraftIntegrations(added, listingCreation, true) : [];
        if (integrations.length && (record.quantity === null || productData.price <= 0 || added.some(({ carModelId }) => !carModelId))) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Do utworzenia szkiców wymagane są model, stan magazynowy i dodatnia cena.');
        }
        ProductBolmaService.validateFitments(added, bolmaPublication, record);

        if (managed && (productData.sku !== record.sku || productData.isManagedByBehemot === false)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nie można zmienić SKU ani sposobu zarządzania produktem.');
        }
        await ProductService.ensureProductRelationsExist(productData);
        await ProductService.ensureSkuAvailable(productData.sku, productId);

        const failed = managed ? record.externalListings.filter(({ syncStatus }) => syncStatus === 'FAILED') : [];
        const draftRetries = await ProductListingService.prepareDraftRetries(productId, failed);
        const updates = await ProductListingService.prepareListingUpdates(record, productData.price, listingChanges, userId, { retryFailures: failed.length > 0 });

        const uploaded = await storeProductImages(files, productData.sku);
        const { productFitments, ...data } = productData;
        return this.saveProductUpdate(record, {
            ...data,
            imagesUrls: [...productData.imagesUrls, ...uploaded.imagesUrls],
            descriptionImagesUrls: [...productData.descriptionImagesUrls, ...uploaded.descriptionImagesUrls],
        }, {
            failedListings: new Map(failed.map(({ id, updatedAt }) => [id, updatedAt])), draftRetries,
            userId, productFitments, updates, integrations, emagTranslations: listingCreation?.emagTranslations,
            bolma: bolmaPublication && { publication: bolmaPublication, product: { ...productData, quantity: record.quantity ?? 0 } },
        });
    }

    static async updateProductDetails(productId: string, productData: UpdateProductDetailsDTO, userId?: string): Promise<ProductResponse> {
        const record = await ProductService.getProductRecord(productId);
        this.ensureProductEditable(record, productData);
        if (!record.isLegacy && record.isManagedByBehemot && record.externalListings.some(({ externalId }) => externalId)
            && Object.keys(productData).some((field) => field !== 'internalNote' && field !== 'warehouseId')) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Zmień dane powiązanych ofert w edycji produktu.');
        }
        if (!(productData.ean ?? record.ean)?.trim()) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Uzupełnij kod EAN.');
        }
        await ProductService.ensureProductRelationsExist({
            ...productData,
            listingTemplateId: productData.departmentId === undefined ? undefined : record.listingTemplate?.id,
        });
        return this.saveProductUpdate(record, productData, { userId });
    }

    static async retryListingDraft(productId: string, listingId: string, input: RetryProductListingDTO, userId?: string) {
        const product = await ProductService.getProductRecord(productId);
        const prepared = await ProductListingService.prepareDraftRetry(product, listingId, input, userId);
        if (prepared) {
            const { retry, confirmMissingAllegroDraft } = prepared;
            if (input.price !== undefined && !product.price?.eq(input.price)) {
                const updates = await ProductListingService.prepareListingUpdates(product, input.price, [], userId);
                await this.saveProductUpdate(product, { price: input.price }, { userId, updates, conflictId: listingId });
            }
            await ProductListingService.retryListingDraft(productId, retry, confirmMissingAllegroDraft, userId);
        }
        return ProductService.getProduct(productId);
    }

    static async retryListingUpdate(productId: string, listingId: string, userId: string, correction: RetryProductListingUpdateDTO) {
        if (correction.price !== undefined || correction.input) {
            const record = await ProductService.getProductRecord(productId);
            const { price, updates } = await ProductListingService.prepareListingCorrection(record, listingId, userId, correction);
            return this.saveProductUpdate(record, { price }, { userId, updates, conflictId: listingId });
        }
        await ProductListingService.retryListingUpdate(productId, listingId, userId);
        return ProductService.getProduct(productId);
    }

    static async retryBolmaUpdate(productId: string, userId: string) {
        const product = await ProductService.getProduct(productId);
        await ProductBolmaService.retryUpdate(product, userId);
        return ProductService.getProduct(productId);
    }

    private static ensureProductEditable(product: ProductRecord, changes: UpdateProductDTO | UpdateProductDetailsDTO, retryFailures = false) {
        if (product.deletionStartedAt) throw new AppError(ErrorNames.CONFLICT, 409, 'Rozpoczęto usuwanie produktu. Edycja jest zablokowana.');
        if (product.isLegacy || !product.isManagedByBehemot) return;
        if (changes.ean !== undefined && changes.ean !== product.ean) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nie można zmienić kodu EAN po utworzeniu produktu.');
        }
        if (product.bolmaSyncStatus === 'PENDING' || product.externalListings.some(({ syncStatus }) => syncStatus === 'PENDING')) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Poczekaj na zakończenie synchronizacji ofert przed edycją produktu.');
        }
        if (!retryFailures && (product.bolmaSyncStatus === 'FAILED' || product.externalListings.some(({ syncStatus }) => syncStatus === 'FAILED'))) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Użyj pełnej edycji produktu z uprawnieniami do integracji, aby ponowić nieudane operacje.');
        }
    }

    private static async saveProductUpdate(
        before: ProductRecord,
        data: Omit<UpdateProductDTO, 'productFitments'> | UpdateProductDetailsDTO,
        { userId, bolma, emagTranslations, updates, ...options }: ProductUpdateOptions & {
            userId?: string; bolma?: { publication: BolmaPublicationDTO; product: CreateProductDTO };
            emagTranslations?: ProductListingCreationDTO['emagTranslations'];
            updates?: Map<string, ProductListingUpdate['input']>;
        },
    ): Promise<ProductResponse> {
        const existingProduct = mapProductResponse(before);
        const bolmaUpdate = await ProductBolmaService.prepareUpdate(existingProduct, data, {
            userId, publication: bolma?.publication,
            pendingUpdate: options.failedListings ? before.bolmaPendingUpdate : undefined,
        });
        const save = (bolmaListings?: BolmaProductListing[]) => ProductRepository.update(
            existingProduct.id, existingProduct.contentVersion, data, { ...options, bolmaUpdate, bolmaListings },
            (after) => ProductListingService.planListingUpdates(before, after, updates, userId),
        );

        const result = bolma
            ? await ProductBolmaService.withPublication(bolma.product, bolma.publication, existingProduct.bolmaListings, save)
            : await save();
        const updatedProduct = result.product;
        await ProductListingService.enqueueAfterUpdate(result, userId, emagTranslations);
        if (bolmaUpdate) await ProductBolmaService.syncListings(updatedProduct, bolmaUpdate, userId);

        const updatedProductResponse = result.updates.length || result.retriedDrafts.length || bolmaUpdate || result.drafts.length
            ? await ProductService.getProduct(existingProduct.id) : mapProductResponse(updatedProduct);

        await createAuditLog({
            entityName: ENTITIES.PRODUCT,
            entityId: existingProduct.id,
            action: ACTIONS.UPDATE,
            operationStatus: OperationStatus.SUCCESS,
            dataBefore: existingProduct,
            dataAfter: updatedProductResponse,
        });

        return updatedProductResponse;
    }
}
