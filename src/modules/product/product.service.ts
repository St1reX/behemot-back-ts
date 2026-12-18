import type { UploadedFile } from '../../types/upload.types';
import { OperationStatus } from '@prisma/client';
import { AppError, ErrorNames } from '../../errors/errorHandler';
import { appWinston } from '../../config/logger/appWinston';
import { createAuditLog, createAuditLogs } from '../../infrastructure/audit/auditLogger';
import { translateWithLibreTranslate } from '../../infrastructure/libretranslate/libreTranslate.adapter';
import { ACTIONS } from '../../shared/constants/actions';
import { ENTITIES } from '../../shared/constants/entities';
import { BolmaService } from '../bolma/bolma.service';
import { withBolmaCatalogLock } from '../bolma/bolma.lock';
import type { BolmaPublicationDTO } from '../bolma/schemas/bolma.schema';
import { CarGenerationRepository } from '../carGeneration/repositories/carGenerationRepository';
import { CarModelRepository } from '../carModel/repositories/carModelRepository';
import { MarketplaceAccountsService } from '../marketplaceIntegrations/accounts/accounts.service';
import type { EmagListingTranslations } from '../marketplaceIntegrations/offers/adapters/emag/emagOffers.schema';
import type { MarketplaceListingDeletionResult } from '../marketplaceIntegrations/offers/types/offers.types';
import { buildMarketplaceConnectionContext, loadOffersIntegration } from '../marketplaceIntegrations/providers/marketplaceConnection';
import { productListingPlaceholders } from '../productListingTemplate/constants/productListingPlaceholders';
import { mapProductListingContent } from '../productListingTemplate/mappers/productListingContentMapper';
import type { ProductListingTemplatePreviewResponse } from '../productListingTemplate/types/productListingTemplate.types';
import { mapProductResponse } from './mappers/productMapper';
import { ProductRepository } from './repositories/productRepository';
import { CreateProductDTO, PreviewProductListingDTO, ProductListingCreationDTO, UpdateProductDetailsDTO, UpdateProductDTO } from './schemas/product.schema';
import { enqueueProductListingDrafts } from './jobs/listingCreation/productListingCreation.queue';
import { DeleteProductResponse, ProductResponse } from './types/product.types';
import { storeProductImages } from './uploads/product.upload';

export class ProductService {
    private static readonly deletingProducts = new Set<string>();
    static async getProducts(): Promise<ProductResponse[]> {
        const products = await ProductRepository.findAll();

        return products.map((product) => mapProductResponse(product));
    }

    static async getProduct(productId: string): Promise<ProductResponse> {
        const product = await ProductRepository.findById(productId);

        if (!product) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono produktu.');
        }

        return mapProductResponse(product);
    }

    static async previewProductListing(product: PreviewProductListingDTO): Promise<ProductListingTemplatePreviewResponse> {
        const [listingTemplate, department, producer, model, generation] = await Promise.all([
            ProductRepository.findActiveListingTemplate(product.listingTemplateId, product.departmentId),
            ProductRepository.findActiveDepartment(product.departmentId),
            ProductRepository.findActiveProducer(product.producerId),
            CarModelRepository.findById(product.carModelId),
            product.carGenerationId ? CarGenerationRepository.findById(product.carGenerationId) : null,
        ]);
        if (!listingTemplate || !department || !producer) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Sprawdź, czy dział, producent i szablon ogłoszenia są nadal dostępne.');
        }
        if (!model || (product.carGenerationId && generation?.carModel.id !== model.id)) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Sprawdź wybrany model i roczniki pojazdu.');
        }

        const { title, summary, description, listingContentError } = mapProductListingContent({
            ...product,
            listingTemplate,
            department,
            producer,
            productFitments: [{ isPrimary: true, carBrand: model.carBrand, carModel: model, carGeneration: generation }],
        });
        if (title === null || summary === null || description === null) {
            const variable = listingContentError?.match(/{{\s*([^{}]+?)\s*}}/)?.[1];
            const label = productListingPlaceholders.find(({ name }) => name === variable)?.label;
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, label
                ? `Wybrany szablon wymaga pola „${label}”. Uzupełnij dane, zmień dopasowanie lub wybierz inny szablon.`
                : 'Sprawdź pola używane w wybranym szablonie ogłoszenia.');
        }
        return { title, summary, description };
    }

    static async prepareEmagTranslations(product: PreviewProductListingDTO): Promise<EmagListingTranslations> {
        const { title, description } = await this.previewProductListing(product);
        const translate = async (target: 'ro' | 'hu' | 'bg') => {
            const [translatedTitle, translatedDescription] = await Promise.all([
                translateWithLibreTranslate(title, 'pl', target, 'text'),
                translateWithLibreTranslate(description, 'pl', target, 'html'),
            ]);
            return { title: translatedTitle, description: translatedDescription };
        };
        const [RO, HU, BG] = await Promise.all([translate('ro'), translate('hu'), translate('bg')]);
        return { RO, HU, BG };
    }

    static async createProduct(
        productData: CreateProductDTO, files: UploadedFile[] = [], listingCreation?: ProductListingCreationDTO,
        actor?: { userId?: string; canCreateDrafts: boolean },
        bolmaPublication?: BolmaPublicationDTO,
    ): Promise<ProductResponse> {
        const settings = new Map(listingCreation?.integrations.map((integration) => [integration.integrationId, integration]));
        const emagTranslations = listingCreation?.emagTranslations;
        if (listingCreation && !actor?.canCreateDrafts) {
            throw new AppError(ErrorNames.FORBIDDEN, 403, 'Nie masz uprawnień do tworzenia ofert w integracjach.');
        }
        if (bolmaPublication && !actor?.canCreateDrafts) {
            throw new AppError(ErrorNames.FORBIDDEN, 403, 'Nie masz uprawnień do dodawania produktów do Bolmy.');
        }
        if (listingCreation && (!productData.productFitments?.length || productData.quantity === undefined || productData.price <= 0)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Do utworzenia szkiców podaj dopasowanie, stan magazynowy i dodatnią cenę.');
        }
        const integrations = settings.size ? await ProductRepository.findDraftIntegrations([...settings.keys()]) : [];
        if (integrations.length !== settings.size) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Co najmniej jedna wybrana integracja została wyłączona lub nie obsługuje tworzenia ofert.');
        }
        if (emagTranslations && integrations.some(({ channel }) => channel === 'EMAG')
            && (emagTranslations.length !== productData.productFitments?.length
                || !productData.productFitments.every((fitment) => emagTranslations.some(({ carModelId, carGenerationId }) =>
                    carModelId === fitment.carModelId && carGenerationId === fitment.carGenerationId,
                )))) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Przygotuj tłumaczenia eMAG dla wszystkich dopasowań produktu.');
        }
        for (const { id, channel, name, publicationDefaults } of integrations) {
            const requirements = MarketplaceAccountsService.getListingRequirements(channel, publicationDefaults);
            if (requirements.publicationDefaultsConfigured === false) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, `Uzupełnij domyślne ustawienia publikacji dla konta „${name}”.`);
            }
            if (requirements.requiresListingShippingRate && !settings.get(id)?.shippingRateId) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, `Wybierz cennik dostawy dla konta „${name}”.`);
            }
        }
        await this.ensureProductRelationsExist(productData);
        await this.ensureProductDataIsAvailable(productData);

        const uploaded = await storeProductImages(files, productData.sku);
        const data = {
            ...productData,
            includePhotosInDescription: productData.includePhotosInDescription ?? listingCreation?.includePhotosInDescription,
            imagesUrls: [...productData.imagesUrls, ...uploaded.imagesUrls],
            descriptionImagesUrls: [...productData.descriptionImagesUrls, ...uploaded.descriptionImagesUrls],
        };
        const { product: createdProduct, drafts } = bolmaPublication
            ? await this.createProductWithBolma(data, integrations, bolmaPublication)
            : await ProductRepository.create(data, integrations);
        let createdProductResponse = mapProductResponse(createdProduct);
        if (listingCreation && drafts.length) {
            try {
                await enqueueProductListingDrafts(drafts.map(({ id, productId, productFitmentId, integrationId, channel }) => {
                    const listingSettings = settings.get(integrationId);
                    if (!listingSettings) throw new Error('Nie znaleziono ustawień szkicu produktu.');
                    const fitment = createdProduct.productFitments.find(({ id }) => id === productFitmentId);
                    const translations = channel === 'EMAG' && fitment ? emagTranslations?.find(({ carModelId, carGenerationId }) =>
                        carModelId === fitment.carModel?.id && carGenerationId === (fitment.carGeneration?.id ?? null),
                    )?.translations : undefined;
                    return {
                        listingId: id, productId, fitmentId: productFitmentId, requestedByUserId: actor?.userId,
                        settings: listingSettings,
                        emagTranslations: translations,
                    };
                }));
            } catch (error) {
                appWinston.error(`Nie udało się dodać szkiców produktu ${createdProduct.id} do kolejki.`, error);
                try {
                    await ProductRepository.failListingDrafts(drafts.map(({ id }) => id), 'Nie udało się dodać szkicu do kolejki.');
                    createdProductResponse = await this.getProduct(createdProduct.id);
                } catch (statusError) {
                    appWinston.error(`Nie udało się odczytać statusów szkiców produktu ${createdProduct.id}.`, statusError);
                }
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

    private static async createProductWithBolma(
        product: CreateProductDTO,
        integrations: NonNullable<Parameters<typeof ProductRepository.create>[1]>,
        publication: BolmaPublicationDTO,
    ) {
        return withBolmaCatalogLock(() => false, async (_token, ensureActive) => {
            await ensureActive();
            const primary = product.productFitments?.find(({ isPrimary }) => isPrimary);
            const department = await ProductRepository.findActiveDepartment(product.departmentId);
            const bolmaProductId = await BolmaService.createProduct(publication, {
                sku: product.sku, title: product.customName, warehouseLocation: product.warehouseLocation,
                carModelId: primary?.carModelId, carGenerationId: primary?.carGenerationId,
                department: department?.shortcut, quantity: product.quantity ?? 0,
            });
            try {
                return await ProductRepository.create({ ...product, bolmaProductId }, integrations);
            } catch (error) {
                try {
                    if (!await ProductRepository.findBolmaProductLink(bolmaProductId)) await BolmaService.deleteProduct(bolmaProductId);
                } catch (cleanupError) {
                    appWinston.error(`Nie udało się uzgodnić zapisu produktu ${product.sku} z rekordem Bolmy ${bolmaProductId}.`, cleanupError);
                }
                throw error;
            }
        });
    }

    static async updateProduct(
        productId: string,
        productData: UpdateProductDTO,
        files: UploadedFile[] = [],
    ): Promise<ProductResponse> {
        const existingProduct = await this.getProduct(productId);

        await this.ensureProductRelationsExist(productData);
        await this.ensureProductDataIsAvailable(productData, productId);

        const uploaded = await storeProductImages(files, productData.sku);
        const { productFitments, ...data } = productData;
        return this.saveProductUpdate(existingProduct, {
            ...data,
            imagesUrls: [...productData.imagesUrls, ...uploaded.imagesUrls],
            descriptionImagesUrls: [...productData.descriptionImagesUrls, ...uploaded.descriptionImagesUrls],
        }, productFitments);
    }

    static async updateProductDetails(productId: string, productData: UpdateProductDetailsDTO): Promise<ProductResponse> {
        const existingProduct = await this.getProduct(productId);
        if (!(productData.ean ?? existingProduct.ean)?.trim()) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Uzupełnij kod EAN.');
        }
        await this.ensureProductRelationsExist({
            ...productData,
            listingTemplateId: productData.departmentId === undefined ? undefined : existingProduct.listingTemplate?.id,
        });
        return this.saveProductUpdate(existingProduct, productData);
    }

    private static async saveProductUpdate(
        existingProduct: ProductResponse,
        data: Omit<UpdateProductDTO, 'productFitments'> | UpdateProductDetailsDTO,
        productFitments?: UpdateProductDTO['productFitments'],
    ): Promise<ProductResponse> {
        const updatedProduct = await ProductRepository.update(existingProduct.id, data, productFitments);
        const updatedProductResponse = mapProductResponse(updatedProduct);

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

    private static async removeBolmaLink({ id, bolmaProductId }: ProductResponse): Promise<void> {
        if (!bolmaProductId) return;
        await BolmaService.deleteProduct(bolmaProductId);
        const result = await ProductRepository.clearBolmaProductId(id, bolmaProductId);
        if (result.count) {
            await createAuditLog({
                entityName: ENTITIES.PRODUCT, entityId: id, action: ACTIONS.UPDATE, operationStatus: OperationStatus.SUCCESS,
                comment: 'Usunięto produkt z katalogu Bolmy.',
                dataBefore: { bolmaProductId }, dataAfter: { bolmaProductId: null },
            });
        }
    }

    static async deleteProduct(productId: string, canDeleteExternalListings: boolean): Promise<DeleteProductResponse> {
        if (this.deletingProducts.has(productId)) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Usuwanie tego produktu już trwa.');
        }
        this.deletingProducts.add(productId);
        try {
            return await this.deleteProductWithListings(productId, canDeleteExternalListings);
        } finally {
            this.deletingProducts.delete(productId);
        }
    }

    private static async deleteProductWithListings(productId: string, canDeleteExternalListings: boolean): Promise<DeleteProductResponse> {
        const existingProduct = await this.getProduct(productId);
        if (existingProduct.isLegacy) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Nie można usunąć produktu zaimportowanego z innego systemu.');
        }
        const listings = existingProduct.externalListings;
        if ((listings.length || existingProduct.bolmaProductId) && !canDeleteExternalListings) {
            throw new AppError(ErrorNames.FORBIDDEN, 403, 'Usunięcie produktów i ofert z katalogów zewnętrznych wymaga uprawnień do edycji integracji.');
        }
        if (listings.some(({ syncStatus }) => syncStatus === 'PENDING')) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Tworzenie szkiców nadal trwa. Spróbuj usunąć produkt po zakończeniu zadań.');
        }

        type Listing = (typeof listings)[number];
        const deletions: { listing: Listing; remove: () => Promise<MarketplaceListingDeletionResult> }[] = [];
        const confirmedListings: Pick<Listing, 'id' | 'externalId' | 'publicationStatus'>[] = [];
        let completed = 0;
        const recordResult = async (listing: Listing, result: MarketplaceListingDeletionResult, executed: boolean) => {
            const { id, externalId, publicationStatus } = listing;
            if (result.kind === 'publication') {
                confirmedListings.push({ id, externalId, publicationStatus: result.publicationStatus });
                if (!executed && publicationStatus === result.publicationStatus) return;
            }
            await ProductRepository.saveListingDeletionResult(productId, { id, externalId }, result);
            completed++;
            await createAuditLog({
                entityName: ENTITIES.PRODUCT, entityId: productId, action: ACTIONS.UPDATE, operationStatus: 'SUCCESS',
                comment: result.kind === 'deleted'
                    ? `Potwierdzono brak oferty na koncie „${listing.integration.name}” i usunięto jej powiązanie.`
                    : `Potwierdzono, że oferta na koncie „${listing.integration.name}” nie jest aktywna.`,
                dataBefore: { listingId: id, externalId, publicationStatus },
                dataAfter: result.kind === 'deleted' ? null : { listingId: id, externalId, ...result },
            });
        };
        const deletionError = (listing: Listing, error: unknown) => {
            if (!(error instanceof AppError)) return error;
            const progress = completed ? ` Zapisano lokalnie wyniki dla ${completed} ofert.` : '';
            return new AppError(ErrorNames.CONFLICT, 409, `Konto „${listing.integration.name}”. ${error.message}${progress}`);
        };
        for (const listing of listings) {
            try {
                const { integration, adapter } = await loadOffersIntegration(listing.integrationId, listing.channel);
                if (!adapter.prepareListingDeletion) {
                    throw new AppError(ErrorNames.CONFLICT, 409, 'Trwałe usuwanie ofert tej integracji jest niedostępne.');
                }
                const deletion = await adapter.prepareListingDeletion(buildMarketplaceConnectionContext(integration), { ...listing, sku: existingProduct.sku });
                if (typeof deletion === 'function') deletions.push({ listing, remove: deletion });
                else await recordResult(listing, deletion, false);
            } catch (error) {
                throw deletionError(listing, error);
            }
        }

        for (const { listing, remove } of deletions) {
            try {
                await recordResult(listing, await remove(), true);
            } catch (error) {
                throw deletionError(listing, error);
            }
        }

        await this.removeBolmaLink(existingProduct);
        const { fitments, crossReferences } = await ProductRepository.softDeleteWithRelations(productId, new Date(), confirmedListings);

        const relatedRecords = [
            [ENTITIES.PRODUCT_FITMENT, fitments],
            [ENTITIES.PRODUCT_CROSS_REFERENCE, crossReferences],
        ] as const;

        await createAuditLogs([
            ...relatedRecords.flatMap(([entityName, records]) => records.map((record) => ({
                entityName,
                entityId: record.id,
                action: ACTIONS.DELETE,
                operationStatus: OperationStatus.SUCCESS,
                comment: `Usunięto wraz z produktem ${existingProduct.sku} (${productId}).`,
                dataBefore: record,
                dataAfter: null,
            }))),
            {
                entityName: ENTITIES.PRODUCT,
                entityId: productId,
                action: ACTIONS.DELETE,
                operationStatus: OperationStatus.SUCCESS,
                dataBefore: existingProduct,
                dataAfter: null,
            },
        ]);

        return {
            message: 'Usunięto produkt.',
        };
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
