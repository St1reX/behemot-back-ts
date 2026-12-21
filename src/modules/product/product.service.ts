import { randomUUID } from 'node:crypto';
import type { UploadedFile } from '../../types/upload.types';
import { OperationStatus } from '@prisma/client';
import { AppError, ErrorNames } from '../../errors/errorHandler';
import { appWinston } from '../../config/logger/appWinston';
import { createAuditLog, createAuditLogs } from '../../infrastructure/audit/auditLogger';
import { translateWithLibreTranslate } from '../../infrastructure/libretranslate/libreTranslate.adapter';
import { ACTIONS } from '../../shared/constants/actions';
import { ENTITIES } from '../../shared/constants/entities';
import { BolmaService } from '../bolma/bolma.service';
import type { BolmaProductListing } from '../bolma/types/bolma.product.types';
import { withBolmaCatalogLock } from '../bolma/bolma.lock';
import { BolmaProductUpdateSchema, type BolmaProductUpdate, type BolmaPublicationDTO } from '../bolma/schemas/bolma.schema';
import { CarGenerationRepository } from '../carGeneration/repositories/carGenerationRepository';
import { CarModelRepository } from '../carModel/repositories/carModelRepository';
import { MarketplaceOffersService } from '../marketplaceIntegrations/offers/offers.service';
import { marketplaceListingSnapshot } from '../marketplaceIntegrations/offers/mappers/marketplaceListingSnapshot';
import { listingContentChanges, mergeListingUpdate } from '../marketplaceIntegrations/offerSync/services/managedListingState';
import { compareManagedListing } from '../marketplaceIntegrations/offerSync/services/nightlyListingChanges';
import { MarketplaceAccountsService } from '../marketplaceIntegrations/accounts/accounts.service';
import type { EmagListingTranslations } from '../marketplaceIntegrations/offers/adapters/emag/emagOffers.schema';
import type { MarketplaceListingDraftSettings } from '../marketplaceIntegrations/offers/types/offers.request.types';
import type { MarketplaceListingDeletion, MarketplaceListingDeletionResult } from '../marketplaceIntegrations/offers/types/offers.types';
import { buildMarketplaceConnectionContext, loadOffersIntegration } from '../marketplaceIntegrations/providers/marketplaceConnection';
import { productListingPlaceholders } from '../productListingTemplate/constants/productListingPlaceholders';
import { mapProductListingContent } from '../productListingTemplate/mappers/productListingContentMapper';
import type { ProductListingTemplatePreviewResponse } from '../productListingTemplate/types/productListingTemplate.types';
import { mapProductResponse } from './mappers/productMapper';
import { ProductRepository } from './repositories/productRepository';
import { CreateProductDTO, PreviewProductListingDTO, ProductListingCreationDTO, ProductListingDraftSnapshotSchema, ProductListingUpdateSnapshotSchema, type ProductListingChanges, type ProductListingEdit, RetryProductListingDTO, RetryProductListingUpdateDTO, UpdateProductDetailsDTO, UpdateProductDTO } from './schemas/product.schema';
import { enqueueProductListingDrafts, enqueueProductListingUpdates, getInitialProductListingDraftJobData, getProductListingDraftJobState } from './jobs/productListing.queue';
import type { DeleteProductResponse, ProductResponse, ProductListingDraftJobData, ProductListingSyncJobData, ProductListingUpdate, ProductUpdateOptions } from './types/product.types';
import { storeProductImages } from './uploads/product.upload';

type DraftProduct = NonNullable<Awaited<ReturnType<typeof ProductRepository.findById>>>;

export class ProductService {
    static async getProducts(): Promise<ProductResponse[]> {
        const products = await ProductRepository.findAll();

        return products.map((product) => mapProductResponse(product));
    }

    private static async getProductRecord(productId: string) {
        const product = await ProductRepository.findById(productId);
        if (!product) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono produktu.');
        return product;
    }

    static async getProduct(productId: string): Promise<ProductResponse> {
        return mapProductResponse(await this.getProductRecord(productId));
    }

    static async getListingErrors(productId: string) {
        const product = await this.getProduct(productId);
        const listings = product.externalListings.filter(({ lastError }) => lastError);
        const originals = [...new Set(listings.flatMap(({ lastError }) => lastError ? [lastError] : []))];
        const translations = new Map<string, string | null>();
        for (let offset = 0; offset < originals.length; offset += 4) {
            await Promise.all(originals.slice(offset, offset + 4).map(async (message) => {
                const polish = /[ąęłńśźż]/iu.test(message) || /^(nie|sprawdź|uzupełnij|wybierz|oferta|produkt|konto)\b/i.test(message);
                const translated = polish ? message : await translateWithLibreTranslate(message, 'auto', 'pl', 'text', AbortSignal.timeout(6000))
                    .catch(() => null);
                translations.set(message, translated);
            }));
        }
        return Object.fromEntries(listings.map(({ id, lastError }) => [id, {
            original: lastError, polish: lastError ? translations.get(lastError) ?? null : null,
        }]));
    }

    static async getListingDraftSettings(productId: string, listingId: string) {
        const { listing } = await this.getManagedListingForRetry(productId, listingId);
        if (listing.externalId) throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic ma już identyfikator. Sprawdź go ponownie.');
        const draft = await this.readListingDraftSettings(productId, listingId);
        return {
            hasSettings: draft.settings?.integrationId === listing.integrationId,
            settings: draft.settings?.integrationId === listing.integrationId ? draft.settings : null,
            allegroReference: listing.channel === 'ALLEGRO' && draft.submissionStarted ? `BHM-${listing.id}` : null,
        };
    }

    static async retryListingDraft(productId: string, listingId: string, input: RetryProductListingDTO, userId?: string) {
        const { product, listing } = await this.getManagedListingForRetry(productId, listingId);
        if (listing.externalId) {
            if (input.settings || input.price !== undefined) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic ma już identyfikator. Odśwież produkt i popraw powiązaną ofertę.');
            }
            const connection = await loadOffersIntegration(listing.integrationId, listing.channel);
            const { error, snapshot } = await this.verifyListingDraft(product, listing, listing.externalId, connection);
            const saved = await ProductRepository.saveDraftVerification(listingId, listing.externalId, listing.updatedAt, product.contentVersion, snapshot, error);
            if (!saved.count) throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic lub produkt zmienił się. Odśwież dane.');
            await createAuditLog({
                userId, entityName: ENTITIES.PRODUCT, entityId: productId, action: ACTIONS.UPDATE,
                operationStatus: error ? 'FAILED' : 'SUCCESS', comment: error ?? 'Potwierdzono dane istniejącego szkicu.',
                dataBefore: { listingId, lastError: listing.lastError }, dataAfter: { listingId, lastError: error ?? null },
            });
            return this.getProduct(productId);
        }
        let draft = await this.readListingDraftSettings(productId, listingId);
        if (listing.syncStatus === 'PENDING') {
            const jobState = await getProductListingDraftJobState(draft.attemptId).catch(() => {
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 503, 'Nie udało się sprawdzić zlecenia w kolejce. Spróbuj ponownie później.');
            });
            if (!['completed', 'failed', 'unknown'].includes(jobState)
                || (jobState === 'unknown' && Date.now() - draft.updatedAt.getTime() < 30_000)) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic jest jeszcze w przygotowaniu. Poczekaj na wynik zlecenia.');
            }
            const abandoned = await ProductRepository.markAbandonedListingDraft(listingId, draft.attemptId, draft.updatedAt);
            if (!abandoned.count) throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic się zmienił. Odśwież produkt.');
            draft = await this.readListingDraftSettings(productId, listingId);
        }
        const settings = input.settings ?? draft.settings;
        if (!settings || settings.integrationId !== listing.integrationId) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Brakuje zapisanych ustawień szkicu. Poproś administratora o pomoc.');
        }
        const [integration] = await ProductRepository.findDraftIntegrations([settings.integrationId]);
        if (!integration) throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Konto jest wyłączone lub nie obsługuje tworzenia szkiców.');
        this.validateListingDraftSettings(integration, settings);
        if (input.price !== undefined && !product.price?.eq(input.price)) {
            const updates = await this.prepareListingUpdates(product, input.price, [], userId);
            await this.saveProductUpdate(product, { price: input.price }, { userId, updates, conflictId: listingId });
        }
        const reserved = await ProductRepository.reserveListingDraftRetry(productId, {
            listingId, settings, submissionStarted: draft.submissionStarted, submittedSku: draft.submittedSku, updatedAt: draft.updatedAt,
        });
        await this.enqueueReservedListingDrafts([{
            ...reserved, requestedByUserId: userId,
            confirmMissingAllegroDraft: listing.channel === 'ALLEGRO' && input.confirmMissingAllegroDraft,
        }]);
        return this.getProduct(productId);
    }

    static async verifyListingDraft(
        product: DraftProduct, listing: DraftProduct['externalListings'][number], externalId: string,
        { integration, adapter }: Awaited<ReturnType<typeof loadOffersIntegration>>,
    ) {
        const context = buildMarketplaceConnectionContext(integration);
        const result = adapter.getListingDetailsForSync
            ? await adapter.getListingDetailsForSync(context, externalId)
            : adapter.getListingDetails && { details: await adapter.getListingDetails(context, externalId), contentLanguage: 'pl', draftError: undefined };
        if (!result) throw new AppError(ErrorNames.CONFLICT, 409, 'Konto nie udostępnia danych szkicu.');
        const { details, contentLanguage, draftError } = result;
        const snapshot = marketplaceListingSnapshot(details);
        const draft = ProductListingDraftSnapshotSchema.safeParse(listing.marketplaceSnapshot);
        const category = draft.data?.confirmedFields?.category ? draft.data.category : draft.data?.draftCreation.settings.categoryId;
        const differences = compareManagedListing(product, {
            listing: {
                ...listing, publicationStatus: 'INACTIVE',
                marketplaceSnapshot: category ? { category } : null,
            },
            details, contentLanguage, snapshot, remote: undefined, account: listing.integration.name, verifyDraft: true,
        });
        const error = draftError ?? details.messages.find(({ type }) => type === 'error')?.message
            ?? (details.publicationStatus !== 'INACTIVE' ? 'Oferta nie ma statusu szkicu.' : undefined)
            ?? (!product.price || product.quantity === null ? 'Uzupełnij cenę i stan produktu.' : undefined)
            ?? (differences.length ? `Nie potwierdzono danych szkicu: ${differences.map(({ field }) => field).join(', ')}.` : undefined);
        return { snapshot, error };
    }

    private static async getManagedListingForRetry(productId: string, listingId: string) {
        const product = await ProductRepository.findById(productId);
        if (!product) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono produktu.');
        const listing = product.externalListings.find(({ id }) => id === listingId);
        if (!listing) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono oferty dla tego produktu.');
        const canRetry = listing.externalId
            ? listing.syncStatus === 'FAILED' && listing.lastSyncedContentVersion === null
                && !(listing.marketplaceSnapshot && typeof listing.marketplaceSnapshot === 'object' && 'pendingUpdate' in listing.marketplaceSnapshot)
            : listing.syncStatus === 'FAILED' || listing.syncStatus === 'PENDING';
        if (product.deletionStartedAt || product.isLegacy || !product.isManagedByBehemot || !canRetry || listing.channel === 'PRESTASHOP') {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Ta oferta nie jest dostępna do ponowienia.');
        }
        return { product, listing };
    }

    private static async readListingDraftSettings(productId: string, listingId: string) {
        const listing = await ProductRepository.findListingDraftSnapshot(productId, listingId);
        if (!listing) throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic się zmienił. Odśwież produkt.');
        const snapshot = ProductListingDraftSnapshotSchema.safeParse(listing.marketplaceSnapshot);
        if (snapshot.success) return { ...snapshot.data.draftCreation, updatedAt: listing.updatedAt };
        const previous = await getInitialProductListingDraftJobData(listingId).catch(() => undefined);
        return {
            settings: previous?.settings ?? null, submissionStarted: previous ? Boolean(previous.submissionStarted) : true,
            attemptId: listingId, submittedSku: undefined, updatedAt: listing.updatedAt,
        };
    }

    private static validateListingDraftSettings(
        { channel, name, publicationDefaults }: Awaited<ReturnType<typeof ProductRepository.findDraftIntegrations>>[number],
        settings: MarketplaceListingDraftSettings,
    ) {
        const requirements = MarketplaceAccountsService.getListingRequirements(channel, publicationDefaults);
        if (requirements.publicationDefaultsConfigured === false) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, `Uzupełnij domyślne ustawienia publikacji dla konta „${name}”.`);
        }
        if (requirements.requiresListingShippingRate && !settings.shippingRateId) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, `Wybierz cennik dostawy dla konta „${name}”.`);
        }
    }

    private static async enqueueReservedListingDrafts(drafts: ProductListingDraftJobData[]) {
        try {
            await enqueueProductListingDrafts(drafts);
            return true;
        } catch (error) {
            appWinston.error('Nie udało się dodać szkiców produktu do kolejki.', error);
            await ProductRepository.failListingDrafts(drafts, 'Nie udało się dodać szkicu do kolejki.');
            return false;
        }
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

    private static async prepareDraftIntegrations(
        fitments: NonNullable<CreateProductDTO['productFitments']>, creation?: ProductListingCreationDTO, allAccounts = false,
    ) {
        const settings = new Map(creation?.integrations.map((integration) => [integration.integrationId, integration]));
        const emagTranslations = creation?.emagTranslations;
        const integrations = await ProductRepository.findDraftIntegrations(allAccounts ? undefined : [...settings.keys()]);
        if (integrations.length !== settings.size) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Lista aktywnych kont zmieniła się. Odśwież formularz i sprawdź ustawienia szkiców.');
        }
        if ((allAccounts || emagTranslations) && integrations.some(({ channel }) => channel === 'EMAG')
            && (!emagTranslations || emagTranslations.length !== fitments.length
                || !fitments.every((fitment) => emagTranslations.some(({ carModelId, carGenerationId }) =>
                    carModelId === fitment.carModelId && carGenerationId === fitment.carGenerationId,
                )))) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Przygotuj tłumaczenia eMAG dla wszystkich dopasowań produktu.');
        }
        return integrations.map((integration) => {
            const listingSettings = settings.get(integration.id);
            if (!listingSettings) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Podaj ustawienia dla wszystkich wybranych kont.');
            this.validateListingDraftSettings(integration, listingSettings);
            return { ...integration, settings: listingSettings };
        });
    }

    private static async enqueueNewDrafts(
        { product, drafts }: Awaited<ReturnType<typeof ProductRepository.create>>,
        userId?: string, emagTranslations?: ProductListingCreationDTO['emagTranslations'],
    ) {
        return this.enqueueReservedListingDrafts(drafts.map(({ id, productId, productFitmentId, settings: listingSettings, channel }) => {
            const fitment = product.productFitments.find(({ id }) => id === productFitmentId);
            const translations = channel === 'EMAG' && fitment ? emagTranslations?.find(({ carModelId, carGenerationId }) =>
                carModelId === fitment.carModel?.id && carGenerationId === (fitment.carGeneration?.id ?? null),
            )?.translations : undefined;
            return {
                listingId: id, productId, fitmentId: productFitmentId, requestedByUserId: userId,
                settings: listingSettings,
                emagTranslations: translations,
            };
        }));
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
        const draftIntegrations = listingCreation ? await this.prepareDraftIntegrations(productData.productFitments ?? [], listingCreation) : [];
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
                const queued = await this.enqueueNewDrafts(result, actor?.userId, listingCreation?.emagTranslations);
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
        const integrations = added.length ? await this.prepareDraftIntegrations(added, listingCreation, true) : [];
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
        const draftRetries: ProductUpdateOptions['draftRetries'] = [];
        for (const listing of failed) {
            if (listing.externalId || !listing.integration.isEnabled || listing.fitments.length !== 1) continue;
            const draft = ProductListingDraftSnapshotSchema.safeParse(listing.marketplaceSnapshot).data?.draftCreation
                ?? await this.readListingDraftSettings(productId, listing.id);
            if (!draft.settings || draft.settings.integrationId !== listing.integrationId) continue;
            draftRetries.push({
                listingId: listing.id, updatedAt: listing.updatedAt, settings: draft.settings,
                submissionStarted: draft.submissionStarted, submittedSku: draft.submittedSku,
            });
        }
        const updates = await this.prepareListingUpdates(record, productData.price, listingChanges, userId, { retryFailures: failed.length > 0 });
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

    private static listingPriceUpdate(
        options: Awaited<ReturnType<typeof MarketplaceOffersService.getListingEditOptions>>,
        price: number, account: string, priceChanged: boolean, retryPrice: boolean,
    ) {
        const current = 'price' in options ? options.price : null;
        const differs = current?.currency === 'PLN' && Number(current.amount) !== price;
        if (!retryPrice && !differs && (!priceChanged || current?.currency === 'PLN')) return;
        if (current?.currency !== 'PLN' || ('lockedFields' in options && (options.archived || options.lockedFields.includes('grossPrice')))) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, `Konto ${account} nie pozwala na zmianę ceny w PLN.`);
        }
        if (price <= 0) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Cena oferty musi być dodatnia.');
        return price.toFixed(2);
    }

    private static async prepareListingUpdates(
        product: DraftProduct, price: number, changes: ProductListingChanges, userId?: string,
        { retryFailures, retryPriceId }: { retryFailures?: boolean; retryPriceId?: string } = {},
    ) {
        const managed = !product.isLegacy && product.isManagedByBehemot;
        const linked = product.externalListings.filter(({ externalId }) => externalId);
        const priceChanged = managed && linked.length > 0 && !product.price?.eq(price);
        const updates = new Map<string, ProductListingUpdate['input']>();
        if (!priceChanged && !changes.length && !retryPriceId && !retryFailures) return updates;
        if (!managed || !userId) throw new AppError(ErrorNames.FORBIDDEN, 403, 'Edycja ofert wymaga uprawnień do aktualizacji integracji.');
        if (priceChanged && price <= 0) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Cena oferty musi być dodatnia.');
        if (priceChanged && product.externalListings.some(({ syncStatus }) => syncStatus === 'PENDING')) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Poczekaj na zakończenie synchronizacji ofert przed zmianą ceny.');
        }
        const inputs = new Map(changes.map(({ listingId, input }) => [listingId, input]));
        for (const listing of linked) {
            const { id, channel, integrationId, integration } = listing;
            const change = inputs.get(id);
            const retry = retryFailures && listing.syncStatus === 'FAILED' && integration.isEnabled && channel !== 'PRESTASHOP';
            if (!retry && !priceChanged && !change && id !== retryPriceId) continue;
            inputs.delete(id);
            if (!integration.isEnabled || channel === 'PRESTASHOP' || listing.syncStatus === 'PENDING'
                || (change && !(channel === 'ALLEGRO' && change.allegro || channel === 'ERLI' && change.erli || channel === 'EMAG' && change.emag))) {
                throw new AppError(ErrorNames.CONFLICT, 409, `Nie można teraz edytować oferty na koncie ${integration.name}.`);
            }
            let pendingInput: ProductListingUpdate['input'] | undefined;
            const saved = listing.marketplaceSnapshot;
            if (listing.syncStatus === 'FAILED' && saved && typeof saved === 'object' && 'pendingUpdate' in saved) {
                const snapshot = ProductListingUpdateSnapshotSchema.safeParse(saved);
                if (!snapshot.success) throw new AppError(ErrorNames.CONFLICT, 409, 'Nie udało się odczytać poprzedniej aktualizacji. Odśwież produkt.');
                pendingInput = snapshot.data.pendingUpdate.input;
            }
            const input = pendingInput && change ? mergeListingUpdate(pendingInput, change) : change ?? pendingInput;
            if (retry && !change) {
                // Retry in the worker so an unavailable account cannot stop updates on other accounts.
                const resendPrice = priceChanged || input?.grossPrice !== undefined;
                if (input || resendPrice || listing.lastSyncedContentVersion === null) {
                    updates.set(id, { ...input, ...(resendPrice && { grossPrice: price.toFixed(2) }) });
                }
                continue;
            }
            const options = await MarketplaceOffersService.getListingEditOptions(integrationId, id);
            const grossPrice = this.listingPriceUpdate(options, price, integration.name, priceChanged, id === retryPriceId || pendingInput?.grossPrice !== undefined);
            if (!grossPrice && !input) continue;
            if (input?.allegro && 'parameterGroups' in options) {
                const { categoryId, parametersCategoryId, parameters } = input.allegro;
                if ((categoryId && !options.categoryOptions.some(({ id }) => id === categoryId))
                    || (parameters && (parametersCategoryId !== options.category.id || parameters.some((change) => {
                        const group = options.parameterGroups.find(({ productIndex, productId }) =>
                            productIndex === (change.productIndex ?? null) && productId === (change.productId ?? null));
                        return !group?.parameters.some((field) => field.id === change.id && field.editable);
                    })))) {
                    throw new AppError(ErrorNames.CONFLICT, 409, 'Kategoria lub parametry Allegro są niedostępne. Odśwież formularz.');
                }
            }
            if (input?.emag && (!('documentation' in options) || !options.documentation?.canLoadParameters
                || options.documentation.version !== input.emag.version)) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Dokumentacja eMAG jest niedostępna lub zmieniła się. Odśwież formularz.');
            }
            if (input?.erli && (!('lockedFields' in options) || options.archived || options.lockedFields.includes('parameters')
                || options.categoryParameters?.version !== input.erli.parameters?.version)) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Parametry ERLI są niedostępne lub zmieniły się. Odśwież formularz.');
            }
            updates.set(id, { ...input, ...(grossPrice && { grossPrice }) });
        }
        if (inputs.size) throw new AppError(ErrorNames.CONFLICT, 409, 'Wybrana oferta nie jest powiązana z produktem.');
        return updates;
    }

    static async retryListingUpdate(productId: string, listingId: string, userId: string, correction: RetryProductListingUpdateDTO) {
        if (correction.price !== undefined || correction.input) {
            const record = await this.getProductRecord(productId);
            const target = record.externalListings.find(({ id }) => id === listingId);
            if (record.isLegacy || !record.isManagedByBehemot || !target?.externalId || target.syncStatus !== 'FAILED') {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Oferta nie ma konfliktu do rozwiązania. Odśwież produkt.');
            }
            const price = correction.price ?? record.price?.toNumber();
            if (!price) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Podaj dodatnią cenę produktu.');
            const changes = correction.input ? [{ listingId, input: correction.input }] : [];
            const updates = await this.prepareListingUpdates(record, price, changes, userId, { retryPriceId: correction.price !== undefined ? listingId : undefined });
            return this.saveProductUpdate(record, { price }, { userId, updates, conflictId: listingId });
        }
        const listing = await ProductRepository.findListingUpdate(productId, listingId);
        const snapshot = ProductListingUpdateSnapshotSchema.safeParse(listing?.marketplaceSnapshot);
        if (!listing || listing.syncStatus !== 'FAILED' || !snapshot.success) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Brak nieudanej aktualizacji do ponowienia.');
        }
        const { price, contentVersion } = listing.product;
        const { input, verifyDraft } = snapshot.data.pendingUpdate;
        if (!price) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Podaj dodatnią cenę produktu.');
        const options = await MarketplaceOffersService.getListingEditOptions(listing.integrationId, listingId);
        const grossPrice = this.listingPriceUpdate(options, price.toNumber(), listing.integration.name, false, input.grossPrice !== undefined);
        if (grossPrice) input.grossPrice = grossPrice;
        const attemptId = randomUUID();
        const reserved = await ProductRepository.reserveListingUpdateRetry(productId, listingId, listing, { input, verifyDraft, contentVersion, attemptId });
        if (!reserved.count) throw new AppError(ErrorNames.CONFLICT, 409, 'Oferta zmieniła się lub konto jest wyłączone.');
        await this.enqueueListingUpdates([{ attemptId, contentVersion, productId, listingId, requestedByUserId: userId, integrationId: listing.integrationId }]);
        return this.getProduct(productId);
    }

    private static async enqueueListingUpdates(updates: ProductListingSyncJobData[]) {
        try {
            await enqueueProductListingUpdates(updates);
        } catch (error) {
            appWinston.error('Nie udało się dodać aktualizacji ofert do kolejki.', error);
            await ProductRepository.failListingUpdates(updates, 'Nie udało się dodać aktualizacji do kolejki.');
        }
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
        before: DraftProduct,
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
            (after) => {
                if (before.isLegacy || !before.isManagedByBehemot) return [];
                const planned: ProductListingUpdate[] = [];
                const remaining = new Map(updates);
                for (const listing of after.externalListings) {
                    if (!listing.externalId) continue;
                    const { id, integrationId, integration, channel } = listing;
                    let input = remaining.get(id);
                    remaining.delete(id);
                    const content = listingContentChanges(before, after, listing);
                    if (content) input = mergeListingUpdate(input ?? {}, { content });
                    if (!input) continue;
                    if (!userId) throw new AppError(ErrorNames.FORBIDDEN, 403, 'Zmiana ofert wymaga uprawnień do edycji integracji.');
                    if (!integration.isEnabled || channel === 'PRESTASHOP') {
                        throw new AppError(ErrorNames.CONFLICT, 409, `Nie można teraz edytować oferty na koncie ${integration.name}.`);
                    }
                    planned.push({
                        attemptId: randomUUID(), listingId: id, integrationId, requestedByUserId: userId,
                        verifyDraft: listing.syncStatus === 'FAILED' && listing.lastSyncedContentVersion === null,
                        input,
                    });
                }
                if (remaining.size) throw new AppError(ErrorNames.CONFLICT, 409, 'Powiązania ofert zmieniły się. Odśwież produkt.');
                return planned;
            },
        );
        const result = bolma ? await this.withBolmaPublication(bolma.product, bolma.publication, existingProduct.bolmaListings, save) : await save();
        const updatedProduct = result.product;
        if (result.drafts.length) await this.enqueueNewDrafts(result, userId, emagTranslations);
        if (result.retriedDrafts.length) {
            await this.enqueueReservedListingDrafts(result.retriedDrafts.map((draft) => ({ ...draft, requestedByUserId: userId })));
        }
        if (result.updates.length) {
            await this.enqueueListingUpdates(result.updates.map(({ listingId, integrationId, attemptId, requestedByUserId }) => ({
                productId: updatedProduct.id, listingId, integrationId, attemptId, requestedByUserId, contentVersion: updatedProduct.contentVersion,
            })));
        }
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

    static async deleteProduct(productId: string, canDeleteExternalListings: boolean): Promise<DeleteProductResponse> {
        const product = await this.getProduct(productId);
        if (!product.isLegacy && (product.externalListings.length || product.bolmaListings.length || product.deletionStatus) && !canDeleteExternalListings) {
            throw new AppError(ErrorNames.FORBIDDEN, 403, 'Usunięcie produktów i ofert z katalogów zewnętrznych wymaga uprawnień do edycji integracji.');
        }
        if (product.deletionStatus === 'PENDING') throw new AppError(ErrorNames.CONFLICT, 409, 'Usuwanie tego produktu już trwa.');
        const startedAt = new Date();
        await ProductRepository.reserveDeletion(productId, product.updatedAt, startedAt);
        let keepBlocked = product.deletionStatus === 'FAILED';
        try {
            const current = await ProductRepository.findById(productId);
            if (!current) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono produktu.');
            if (current.isLegacy !== product.isLegacy || (!current.isLegacy && !canDeleteExternalListings
                && (current.externalListings.length || current.bolmaListings.length))) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Powiązania produktu zmieniły się. Odśwież dane.');
            }
            const confirmed = current.isLegacy ? null : await this.deleteProductFromIntegrations(current, startedAt, () => {
                keepBlocked = true;
            });
            return await this.deleteProductWithRelations(product, startedAt, confirmed);
        } catch (error) {
            const message = error instanceof AppError ? error.message : 'Nie potwierdzono usunięcia produktu. Ponów usuwanie.';
            await ProductRepository.interruptDeletion(productId, startedAt, keepBlocked ? message : null);
            throw error;
        }
    }

    private static async deleteProductFromIntegrations(existingProduct: DraftProduct, startedAt: Date, markStarted: () => void) {
        const productId = existingProduct.id;
        const listings = existingProduct.externalListings;
        type Listing = (typeof listings)[number];
        const deletions: { listing: Listing; remove: MarketplaceListingDeletion }[] = [];
        const confirmedListings: Pick<Listing, 'id' | 'externalId' | 'publicationStatus'>[] = [];
        let completed = 0;
        const recordResult = async (listing: Listing, result: MarketplaceListingDeletionResult, executed: boolean) => {
            const { id, externalId, publicationStatus } = listing;
            if (result.kind === 'publication') {
                confirmedListings.push({ id, externalId, publicationStatus: result.publicationStatus });
                if (!executed && publicationStatus === result.publicationStatus) return;
            }
            await ProductRepository.saveListingDeletionResult(startedAt, productId, { id, externalId }, result);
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
                const draft = !listing.externalId && listing.syncStatus === 'FAILED'
                    ? ProductListingDraftSnapshotSchema.safeParse(listing.marketplaceSnapshot).data?.draftCreation : undefined;
                if (draft && !draft.submissionStarted) {
                    deletions.push({ listing, remove: { kind: 'deleted' } });
                    continue;
                }
                await ProductRepository.renewDeletion(productId, startedAt);
                const { integration, adapter } = await loadOffersIntegration(listing.integrationId, listing.channel);
                if (!adapter.prepareListingDeletion) {
                    throw new AppError(ErrorNames.CONFLICT, 409, 'Trwałe usuwanie ofert tej integracji jest niedostępne.');
                }
                const deletion = await adapter.prepareListingDeletion(buildMarketplaceConnectionContext(integration), {
                    id: listing.id, externalId: listing.externalId, sku: draft?.submittedSku ?? existingProduct.sku,
                });
                deletions.push({ listing, remove: deletion });
            } catch (error) {
                throw deletionError(listing, error);
            }
        }

        for (const { listing, remove } of deletions) {
            try {
                await ProductRepository.renewDeletion(productId, startedAt);
                if (typeof remove === 'function' || remove.kind === 'deleted') markStarted();
                if (typeof remove === 'function') await recordResult(listing, await remove(), true);
                else await recordResult(listing, remove, false);
            } catch (error) {
                throw deletionError(listing, error);
            }
        }

        if (existingProduct.bolmaListings.length) {
            const ids = existingProduct.bolmaListings.map(({ externalId }) => externalId);
            await withBolmaCatalogLock(() => false, async (_token, ensureActive) => {
                await ensureActive();
                await ProductRepository.renewDeletion(productId, startedAt);
                markStarted();
                await BolmaService.deleteProducts(ids, existingProduct.sku);
            });
            await createAuditLog({
                entityName: ENTITIES.PRODUCT, entityId: productId, action: ACTIONS.UPDATE, operationStatus: OperationStatus.SUCCESS,
                comment: 'Usunięto wpisy z katalogu Bolmy.', dataBefore: { externalIds: ids }, dataAfter: null,
            });
        }
        return confirmedListings;
    }

    private static async deleteProductWithRelations(
        existingProduct: ProductResponse, startedAt: Date,
        confirmedListings: Pick<ProductResponse['externalListings'][number], 'id' | 'externalId' | 'publicationStatus'>[] | null,
    ): Promise<DeleteProductResponse> {
        const productId = existingProduct.id;
        const { fitments, crossReferences } = await ProductRepository.softDeleteWithRelations(startedAt, productId, new Date(), confirmedListings);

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
