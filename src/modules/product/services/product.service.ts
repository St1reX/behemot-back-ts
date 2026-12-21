import type { UploadedFile } from '../../../types/upload.types';
import { OperationStatus } from '@prisma/client';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { appWinston } from '../../../config/logger/appWinston';
import { createAuditLog } from '../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { BolmaService } from '../../bolma/bolma.service';
import type { BolmaProductListing } from '../../bolma/types/bolma.product.types';
import { withBolmaCatalogLock } from '../../bolma/bolma.lock';
import { BolmaProductUpdateSchema, type BolmaProductUpdate, type BolmaPublicationDTO } from '../../bolma/schemas/bolma.schema';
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
import { ProductListingService } from './productListing.service';

export class ProductService {
    static async getProducts(): Promise<ProductResponse[]> {
        const products = await ProductRepository.findAll();

        return products.map((product) => mapProductResponse(product));
    }

    static async getProductRecord(productId: string) {
        const product = await ProductRepository.findById(productId);
        if (!product) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono produktu.');
        return product;
    }

    static async getProduct(productId: string): Promise<ProductResponse> {
        return mapProductResponse(await this.getProductRecord(productId));
    }

    static async getListingErrors(productId: string) {
        const product = await this.getProduct(productId);
        return ProductListingService.translateListingErrors(product.externalListings);
    }

    static async getListingDraftSettings(productId: string, listingId: string) {
        const product = await this.getProductRecord(productId);
        return ProductListingService.getListingDraftSettings(product, listingId);
    }

    static async retryListingDraft(productId: string, listingId: string, input: RetryProductListingDTO, userId?: string) {
        const product = await this.getProductRecord(productId);
        const prepared = await ProductListingService.prepareDraftRetry(product, listingId, input, userId);
        if (prepared) {
            const { retry, confirmMissingAllegroDraft } = prepared;
            if (input.price !== undefined && !product.price?.eq(input.price)) {
                const updates = await ProductListingService.prepareListingUpdates(product, input.price, [], userId);
                await this.saveProductUpdate(product, { price: input.price }, { userId, updates, conflictId: listingId });
            }
            await ProductListingService.retryListingDraft(productId, retry, confirmMissingAllegroDraft, userId);
        }
        return this.getProduct(productId);
    }

    private static validateBolmaFitments(
        required: { carModelId?: string | null; carGenerationId: string | null }[], publication?: BolmaPublicationDTO,
    ) {
        if (!publication || publication.fitments.length !== required.length
            || !required.every((item) => publication.fitments.some(({ carModelId, carGenerationId }) =>
                carModelId === item.carModelId && carGenerationId === item.carGenerationId))) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Przypisz osobną kategorię Bolmy do każdego dopasowania bez wpisu.');
        }
    }

    static async createProduct(
        productData: CreateProductDTO, files: UploadedFile[] = [], listingCreation?: ProductListingCreationDTO,
        actor?: { userId?: string; canCreateDrafts: boolean },
        bolmaPublication?: BolmaPublicationDTO,
    ): Promise<ProductResponse> {
        if (listingCreation && !actor?.canCreateDrafts) {
            throw new AppError(ErrorNames.FORBIDDEN, 403, 'Nie masz uprawnień do tworzenia ofert w integracjach.');
        }
        if (bolmaPublication && !actor?.canCreateDrafts) {
            throw new AppError(ErrorNames.FORBIDDEN, 403, 'Nie masz uprawnień do dodawania produktów do Bolmy.');
        }
        if (bolmaPublication) this.validateBolmaFitments(productData.productFitments ?? [], bolmaPublication);
        if (listingCreation && (!productData.productFitments?.length || productData.quantity === undefined || productData.price <= 0)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Do utworzenia szkiców podaj dopasowanie, stan magazynowy i dodatnią cenę.');
        }
        const draftIntegrations = listingCreation ? await ProductListingService.prepareDraftIntegrations(productData.productFitments ?? [], listingCreation) : [];
        await this.ensureProductRelationsExist(productData);
        await this.ensureProductDataIsAvailable(productData);

        const uploaded = await storeProductImages(files, productData.sku);
        const data = {
            ...productData,
            includePhotosInDescription: productData.includePhotosInDescription ?? listingCreation?.includePhotosInDescription,
            imagesUrls: [...productData.imagesUrls, ...uploaded.imagesUrls],
            descriptionImagesUrls: [...productData.descriptionImagesUrls, ...uploaded.descriptionImagesUrls],
        };
        const save = (listings?: BolmaProductListing[]) => ProductRepository.create(data, draftIntegrations, listings);
        const result = bolmaPublication ? await this.withBolmaPublication(data, bolmaPublication, [], save) : await save();
        const { product: createdProduct, drafts } = result;
        let createdProductResponse = mapProductResponse(createdProduct);
        if (drafts.length) {
            try {
                const queued = await ProductListingService.enqueueNewDrafts(result, actor?.userId, listingCreation?.emagTranslations);
                if (!queued) createdProductResponse = await this.getProduct(createdProduct.id);
            } catch (statusError) {
                appWinston.error(`Nie udało się odczytać statusów szkiców produktu ${createdProduct.id}.`, statusError);
            }
        }

        await createAuditLog({
            entityName: ENTITIES.PRODUCT,
            entityId: createdProduct.id,
            action: ACTIONS.CREATE,
            operationStatus: OperationStatus.SUCCESS,
            dataBefore: null,
            dataAfter: createdProductResponse,
        });

        return createdProductResponse;
    }

    private static async withBolmaPublication<T>(
        product: CreateProductDTO, publication: BolmaPublicationDTO, existing: ProductResponse['bolmaListings'],
        save: (listings: BolmaProductListing[]) => Promise<T>,
    ) {
        return withBolmaCatalogLock(() => false, async (_token, ensureActive) => {
            await ensureActive();
            const department = await ProductRepository.findActiveDepartment(product.departmentId);
            const bolmaListings = await BolmaService.createProducts(publication, {
                sku: product.sku, title: product.customName, warehouseLocation: product.warehouseLocation,
                department: department?.shortcut, grossPrice: product.price, quantity: product.quantity ?? 0,
            }, existing);
            try {
                await ensureActive();
                return await save(bolmaListings);
            } catch (error) {
                const ids = bolmaListings.map(({ externalId }) => externalId);
                try {
                    if (!await ProductRepository.findBolmaProductLink(ids)) await BolmaService.deleteProducts(ids, product.sku);
                } catch (cleanupError) {
                    appWinston.error(`Nie udało się uzgodnić zapisu produktu ${product.sku} z wpisami Bolmy ${ids.join(', ')}.`, cleanupError);
                }
                throw error;
            }
        });
    }

    private static ensureProductEditable(product: ProductResponse, changes: UpdateProductDTO | UpdateProductDetailsDTO, retryFailures = false) {
        if (product.deletionStatus) throw new AppError(ErrorNames.CONFLICT, 409, 'Rozpoczęto usuwanie produktu. Edycja jest zablokowana.');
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

    static async updateProduct(
        productId: string,
        productData: UpdateProductDTO,
        files: UploadedFile[] = [],
        { listingChanges = [], listingCreation, bolmaPublication, userId }: ProductListingEdit & { userId?: string } = {},
    ): Promise<ProductResponse> {
        const record = await this.getProductRecord(productId);
        const existingProduct = mapProductResponse(record);
        this.ensureProductEditable(existingProduct, productData, Boolean(userId));
        const managed = !existingProduct.isLegacy && existingProduct.isManagedByBehemot;
        const added = managed ? productData.productFitments?.filter(({ id }) => !id) ?? [] : [];
        if ((added.length || listingCreation || bolmaPublication) && (!managed || !userId)) {
            throw new AppError(ErrorNames.FORBIDDEN, 403, 'Dodawanie ofert wymaga produktu zarządzanego przez Behemota i uprawnień do integracji.');
        }
        if (listingCreation && !added.length) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Szkice można utworzyć tylko dla nowych dopasowań.');
        }
        const integrations = added.length ? await ProductListingService.prepareDraftIntegrations(added, listingCreation, true) : [];
        if (integrations.length && (existingProduct.quantity === null || productData.price <= 0 || added.some(({ carModelId }) => !carModelId))) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Do utworzenia szkiców wymagane są model, stan magazynowy i dodatnia cena.');
        }
        if (bolmaPublication || (added.length && existingProduct.bolmaListings.length)) {
            const linked = new Set(existingProduct.bolmaListings.flatMap(({ fitmentIds }) => fitmentIds));
            const missing = existingProduct.productFitments.filter(({ id }) => !linked.has(id)).map(({ carModel, carGeneration }) => ({
                carModelId: carModel?.id, carGenerationId: carGeneration?.id ?? null,
            }));
            this.validateBolmaFitments([...missing, ...added], bolmaPublication);
        }
        if (managed && (productData.sku !== existingProduct.sku || productData.isManagedByBehemot === false)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nie można zmienić SKU ani sposobu zarządzania produktem.');
        }
        await this.ensureProductRelationsExist(productData);
        await this.ensureProductDataIsAvailable(productData, productId);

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
            bolma: bolmaPublication && { publication: bolmaPublication, product: { ...productData, quantity: existingProduct.quantity ?? 0 } },
        });
    }

    static async retryListingUpdate(productId: string, listingId: string, userId: string, correction: RetryProductListingUpdateDTO) {
        if (correction.price !== undefined || correction.input) {
            const record = await this.getProductRecord(productId);
            const { price, updates } = await ProductListingService.prepareListingCorrection(record, listingId, userId, correction);
            return this.saveProductUpdate(record, { price }, { userId, updates, conflictId: listingId });
        }
        await ProductListingService.retryListingUpdate(productId, listingId, userId);
        return this.getProduct(productId);
    }

    static async updateProductDetails(productId: string, productData: UpdateProductDetailsDTO, userId?: string): Promise<ProductResponse> {
        const record = await this.getProductRecord(productId);
        const existingProduct = mapProductResponse(record);
        this.ensureProductEditable(existingProduct, productData);
        if (!existingProduct.isLegacy && existingProduct.isManagedByBehemot && existingProduct.externalListings.some(({ externalId }) => externalId)
            && Object.keys(productData).some((field) => field !== 'internalNote' && field !== 'warehouseId')) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Zmień dane powiązanych ofert w edycji produktu.');
        }
        if (!(productData.ean ?? existingProduct.ean)?.trim()) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Uzupełnij kod EAN.');
        }
        await this.ensureProductRelationsExist({
            ...productData,
            listingTemplateId: productData.departmentId === undefined ? undefined : existingProduct.listingTemplate?.id,
        });
        return this.saveProductUpdate(record, productData, { userId });
    }

    static async retryBolmaUpdate(productId: string, userId: string) {
        const product = await this.getProduct(productId);
        if (!product.canRetryBolmaUpdate) throw new AppError(ErrorNames.CONFLICT, 409, 'Nie ma aktualizacji Bolmy do ponowienia.');
        const [reserved] = await ProductRepository.reserveBolmaRetry(productId, product.updatedAt);
        if (!reserved) throw new AppError(ErrorNames.CONFLICT, 409, 'Aktualizacja Bolmy jest w toku lub nie wymaga ponowienia. Odśwież produkt.');
        await this.syncBolmaListings({ ...product, updatedAt: reserved.updatedAt }, reserved.bolmaPendingUpdate, userId);
        return this.getProduct(productId);
    }

    private static async syncBolmaListings(
        product: Pick<ProductResponse, 'id' | 'sku' | 'updatedAt'> & { bolmaListings: { externalId: string }[] },
        changes: unknown, userId?: string,
    ) {
        const ids = product.bolmaListings.map(({ externalId }) => externalId);
        let message: string | null = null;
        try {
            const update = BolmaProductUpdateSchema.parse(changes);
            await BolmaService.updateProducts(ids, product.sku, update);
        } catch (error) {
            appWinston.error(`Nie udało się zaktualizować wpisów Bolmy dla produktu ${product.id}.`, error);
            message = error instanceof AppError ? error.message : 'Nie udało się potwierdzić aktualizacji wpisów Bolmy. Ponów synchronizację.';
        }
        const saved = await ProductRepository.finishBolmaUpdate(product.id, product.updatedAt, message);
        if (!saved.count) return;
        await createAuditLog({
            userId, entityName: ENTITIES.PRODUCT, entityId: product.id, action: ACTIONS.UPDATE,
            operationStatus: message ? 'FAILED' : 'SUCCESS', comment: message ?? 'Zaktualizowano wpisy produktu w Bolmie.',
            dataBefore: { externalIds: ids }, dataAfter: { externalIds: ids, lastError: message },
        });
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
        let bolmaUpdate: BolmaProductUpdate | undefined;
        if (!existingProduct.isLegacy && existingProduct.isManagedByBehemot && existingProduct.bolmaListings.length) {
            const changes: { [K in keyof BolmaProductUpdate]?: BolmaProductUpdate[K] | null } = {};
            if (options.failedListings && before.bolmaSyncStatus === 'FAILED') {
                const pending = BolmaProductUpdateSchema.safeParse(before.bolmaPendingUpdate);
                if (!pending.success) throw new AppError(ErrorNames.CONFLICT, 409, 'Nie udało się odczytać oczekującej aktualizacji Bolmy.');
                Object.assign(changes, pending.data);
            }
            if (data.price !== undefined && data.price !== existingProduct.price?.toNumber()) changes.grossPrice = data.price;
            if (data.customName !== undefined && data.customName !== existingProduct.customName) changes.title = data.customName;
            if (data.warehouseLocation !== undefined && data.warehouseLocation !== existingProduct.warehouseLocation) {
                changes.warehouseLocation = data.warehouseLocation;
            }
            if (data.departmentId !== undefined && data.departmentId !== existingProduct.department?.id) {
                changes.department = data.departmentId ? (await ProductRepository.findActiveDepartment(data.departmentId))?.shortcut ?? null : null;
            }
            for (const field of ['length', 'weight'] as const) {
                if (data[field] !== undefined && data[field] !== existingProduct[field]?.toNumber()) changes[field] = bolma?.publication[field] ?? data[field];
            }
            if (Object.keys(changes).length) {
                if (!userId) throw new AppError(ErrorNames.FORBIDDEN, 403, 'Zmiana danych Bolmy wymaga uprawnień do edycji integracji.');
                const parsed = BolmaProductUpdateSchema.safeParse(changes);
                if (!parsed.success) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Sprawdź nazwę, cenę, lokalizację, skrót działu (do 2 znaków), długość i wagę dla Bolmy.');
                bolmaUpdate = parsed.data;
            }
        }
        const save = (bolmaListings?: BolmaProductListing[]) => ProductRepository.update(
            existingProduct.id, existingProduct.contentVersion, data, { ...options, bolmaUpdate, bolmaListings },
            (after) => ProductListingService.planListingUpdates(before, after, updates, userId),
        );
        const result = bolma ? await this.withBolmaPublication(bolma.product, bolma.publication, existingProduct.bolmaListings, save) : await save();
        const updatedProduct = result.product;
        await ProductListingService.enqueueAfterUpdate(result, userId, emagTranslations);
        if (bolmaUpdate) await this.syncBolmaListings(updatedProduct, bolmaUpdate, userId);
        const updatedProductResponse = result.updates.length || result.retriedDrafts.length || bolmaUpdate || result.drafts.length
            ? await this.getProduct(existingProduct.id) : mapProductResponse(updatedProduct);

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

    private static async ensureProductRelationsExist(
        { warehouseId, listingTemplateId, departmentId, producerId }:
            Pick<UpdateProductDetailsDTO, 'warehouseId' | 'departmentId' | 'producerId'> & { listingTemplateId?: string },
    ) {
        const [warehouse, listingTemplate, department, producer] = await Promise.all([
            warehouseId && ProductRepository.findActiveWarehouse(warehouseId),
            listingTemplateId && ProductRepository.findActiveListingTemplate(listingTemplateId, departmentId ?? null),
            departmentId && ProductRepository.findActiveDepartment(departmentId),
            producerId && ProductRepository.findActiveProducer(producerId),
        ]);

        if (warehouseId && !warehouse) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono magazynu.');
        }

        if (departmentId && !department) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono działu.');
        }

        if (listingTemplateId && !listingTemplate) {
            throw new AppError(
                ErrorNames.RESOURCE_NOT_FOUND,
                404,
                'Nie znaleziono szablonu oferty dla wybranego działu.',
            );
        }

        if (producerId && !producer) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono producenta.');
        }
    }

    private static async ensureProductDataIsAvailable(
        productData: CreateProductDTO | UpdateProductDTO,
        excludedProductId?: string,
    ) {
        const existingProduct = await ProductRepository.findConflictingProduct(productData, excludedProductId);

        if (existingProduct) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Numer SKU produktu jest już zajęty.');
        }
    }
}
