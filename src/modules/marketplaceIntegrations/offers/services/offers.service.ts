import type { MarketplaceIntegrationChannel } from '@prisma/client';
import { MarketplaceAccountsService } from '../../accounts/accounts.service';
import { appWinston } from '../../../../config/logger/appWinston';
import { validateImageSignature } from '../../../../config/multer';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { createAuditLog } from '../../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../../shared/constants/actions';
import { ENTITIES } from '../../../../shared/constants/entities';
import type { UploadedFile } from '../../../../types/upload.types';
import { MarketplaceOffersRepository } from '../repositories/offers.repository';
import type { ListingUpdateSync, MarketplacePublicationResult } from '../types/offers.types';
import { marketplaceListingSnapshot, type MarketplaceListingSnapshot } from '../mappers/marketplaceListingSnapshot';
import type { MarketplaceListingCreationParametersQuery, MarketplaceListingDraftSettings, MarketplaceListingsMerge, MarketplaceListingUpdate } from '../types/offers.request.types';
import type { MarketplaceListingCategorySearch, MarketplaceListingMergeOutcome, MarketplaceListingPublication } from '../types/offers.response.types';
import { buildMarketplaceConnectionContext, loadOffersIntegration } from '../../providers/marketplaceConnection';
import { getListingCategoryCatalogueScope, normalizeCategoryName } from '../../providers/listingCategoryCatalogue';
import type { MarketplaceListingCategorySearchQuery } from '../schemas/offers.schema';

export class MarketplaceOffersService {
    private static readonly mergingListings = new Set<string>();

    static validateListingDraftSettings(
        { channel, name, publicationDefaults }: { channel: MarketplaceIntegrationChannel; name: string; publicationDefaults: unknown },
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

    static async getListingCreationCategories(integrationId: string, query: { parentId?: string; cursor?: number }) {
        const { integration, adapter } = await loadOffersIntegration(integrationId);
        if (!adapter.getListingCreationCategories) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Wybór kategorii dla nowych ofert tego kanału nie jest dostępny.');
        }
        return adapter.getListingCreationCategories(buildMarketplaceConnectionContext(integration), query);
    }

    static async searchListingCreationCategories(
        integrationId: string,
        { search, parentId, root }: MarketplaceListingCategorySearchQuery,
    ): Promise<MarketplaceListingCategorySearch> {
        const { integration, adapter } = await loadOffersIntegration(integrationId);
        if (integration.channel === 'PRESTASHOP' || !adapter.getListingCreationCategories) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Wyszukiwanie kategorii tego kanału nie jest dostępne.');
        }
        const scope = getListingCategoryCatalogueScope(integration);
        const catalogue = await MarketplaceOffersRepository.findCategoryCatalogue(integration.channel, scope);
        if (!catalogue?.syncedAt) {
            return { categories: [], indexing: false, error: 'Zsynchronizuj oferty tej integracji, aby pobrać katalog kategorii.' };
        }
        if (!search && !parentId && !root) return { categories: [], indexing: false, error: null };

        const phrase = normalizeCategoryName(search ?? '');
        if (search && !phrase) return { categories: [], indexing: false, error: null };
        const rows = await MarketplaceOffersRepository.findListingCategories(integration.channel, scope, phrase, parentId ?? null);
        const categories = rows.map(({ externalId, ...row }) => ({
            category: { id: externalId, ...row },
            nameMatches: Number(normalizeCategoryName(row.name).includes(phrase)),
        })).sort((a, b) => b.nameMatches - a.nameMatches || a.category.name.localeCompare(b.category.name, 'pl')
            || a.category.path.localeCompare(b.category.path, 'pl')).map(({ category }) => category);

        return { categories, indexing: false, error: null };
    }

    static async getListingCreationParameters(integrationId: string, categoryId: string, query: MarketplaceListingCreationParametersQuery) {
        const { integration, adapter } = await loadOffersIntegration(integrationId);
        if (!adapter.getListingCreationParameters) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Parametry kategorii dla nowych ofert tego kanału nie są dostępne.');
        }
        return adapter.getListingCreationParameters(buildMarketplaceConnectionContext(integration), categoryId, query);
    }

    static async getListingShippingRates(integrationId: string) {
        const { integration, adapter } = await loadOffersIntegration(integrationId);
        if (!adapter.getListingShippingRates) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Cenniki dostaw tego kanału nie są dostępne w kreatorze.');
        }
        return adapter.getListingShippingRates(buildMarketplaceConnectionContext(integration));
    }

    static async mergeListings(integrationId: string, productId: string, userId: string, input: MarketplaceListingsMerge) {
        const { keepListingId, deactivateListingIds } = input;
        const groupKey = `${integrationId}:${productId}`;
        if (this.mergingListings.has(groupKey)) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Scalanie ofert tego produktu na tym koncie już trwa.');
        }
        this.mergingListings.add(groupKey);

        try {
            const listingIds = [keepListingId, ...deactivateListingIds];
            const listings = await MarketplaceOffersRepository.findMergeListings(integrationId, productId, listingIds);
            const statuses = new Map(listings.map(({ id, publicationStatus }) => [id, publicationStatus]));
            if (listings.length !== listingIds.length || statuses.get(keepListingId) !== 'ACTIVE'
                || listings.some(({ publicationStatus }) => publicationStatus !== 'ACTIVE' && publicationStatus !== 'ENDED' && publicationStatus !== 'INACTIVE')) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Lista ofert lub ich statusy się zmieniły. Odśwież dane i sprawdź wybór.');
            }

            const kept = await this.updateListingPublication(integrationId, keepListingId, userId);
            if (kept.publicationStatus !== 'ACTIVE' || kept.operationId) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Integracja nie potwierdziła, że wybrana oferta jest aktywna. Sprawdź jej status.');
            }

            const outcomes: MarketplaceListingMergeOutcome[] = [];
            for (const listingId of deactivateListingIds) {
                if (statuses.get(listingId) !== 'ACTIVE') {
                    outcomes.push({ listingId, status: 'deactivated', error: null });
                    continue;
                }

                try {
                    const result = await this.updateListingPublication(integrationId, listingId, userId, 'ENDED');
                    if (!result.error && result.operationId) {
                        outcomes.push({ listingId, status: 'accepted', error: null });
                    } else if (!result.error && (result.publicationStatus === 'ENDED' || result.publicationStatus === 'INACTIVE')) {
                        outcomes.push({ listingId, status: 'deactivated', error: null });
                    } else {
                        outcomes.push({ listingId, status: 'failed', error: result.error ?? 'Integracja nie potwierdziła dezaktywacji.' });
                    }
                } catch (error) {
                    outcomes.push({ listingId, status: 'failed', error: error instanceof AppError ? error.message : 'Nie udało się potwierdzić dezaktywacji.' });
                }
            }
            return { outcomes };
        } finally {
            this.mergingListings.delete(groupKey);
        }
    }

    private static async withListingMutation<T>(listingId: string, productId: string, integrationId: string, externalId: string, run: () => Promise<T>) {
        const startedAt = new Date();
        const reserved = await MarketplaceOffersRepository.reserveMutation(listingId, productId, integrationId, externalId, startedAt);
        if (!reserved.count) throw new AppError(ErrorNames.CONFLICT, 409, 'Oferta zmieniła się lub trwa inna operacja.');
        try {
            return await run();
        } finally {
            await MarketplaceOffersRepository.releaseMutation(listingId, startedAt);
        }
    }

    static async updateListingPublication(integrationId: string, listingId: string, userId: string, requestedStatus?: 'ACTIVE' | 'ENDED', operationId?: string): Promise<MarketplaceListingPublication> {
        try {
            const { productId, externalId, integration, adapter } = await this.loadLinkedOffer(integrationId, listingId);
            const context = buildMarketplaceConnectionContext(integration);
            let result: MarketplacePublicationResult;
            if (requestedStatus) {
                if (!adapter.setListingPublication) {
                    throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Zmiana aktywności ofert tego kanału nie jest jeszcze obsługiwana.');
                }
                const publish = adapter.setListingPublication.bind(adapter);
                result = await this.withListingMutation(listingId, productId, integrationId, externalId,
                    () => publish(context, externalId, requestedStatus));
            } else {
                if (!adapter.getListingPublication) {
                    throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Odczyt statusu publikacji ofert tego kanału nie jest jeszcze obsługiwany.');
                }
                result = await adapter.getListingPublication(context, externalId, operationId);
            }
            const { externalUrl, ...publication } = result;
            if (publication.publicationStatus !== null) {
                await MarketplaceOffersRepository.updatePublicationStatus(integrationId, listingId, externalId, publication.publicationStatus, externalUrl);
            }
            if (requestedStatus) {
                await createAuditLog({
                    userId, entityName: ENTITIES.INTEGRATION, entityId: integrationId, action: ACTIONS.UPDATE,
                    operationStatus: result.error ? 'FAILED' : 'SUCCESS', dataBefore: null,
                    dataAfter: { listingId, requestedStatus, ...result },
                    comment: result.error ?? (result.operationId ? 'Integracja przyjęła żądanie zmiany aktywności oferty.' : 'Potwierdzono zmianę aktywności oferty.'),
                });
            }
            return publication;
        } catch (error) {
            if (requestedStatus) {
                await createAuditLog({
                    userId, entityName: ENTITIES.INTEGRATION, entityId: integrationId, action: ACTIONS.UPDATE,
                    operationStatus: 'FAILED', dataBefore: null,
                    dataAfter: { listingId, requestedStatus },
                    comment: error instanceof AppError ? error.message : 'Nie potwierdzono zmiany aktywności oferty. Przed ponowieniem należy sprawdzić jej status.',
                });
            }
            throw error;
        }
    }

    static async getListingPreview(integrationId: string, listingId: string) {
        const { externalId, integration, adapter } = await this.loadLinkedOffer(integrationId, listingId);
        if (!adapter.getListingPreview) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Skrócony podgląd ofert tego kanału nie jest jeszcze dostępny.');
        }
        const preview = await adapter.getListingPreview(buildMarketplaceConnectionContext(integration), externalId);
        return { ...preview, images: preview.images.slice(0, 1) };
    }

    static async getListingDraftDetails(
        { integration, adapter }: Awaited<ReturnType<typeof loadOffersIntegration>>, externalId: string,
    ) {
        const context = buildMarketplaceConnectionContext(integration);
        const result = adapter.getListingDetailsForSync
            ? await adapter.getListingDetailsForSync(context, externalId)
            : adapter.getListingDetails && { details: await adapter.getListingDetails(context, externalId), contentLanguage: 'pl', draftError: undefined };
        if (!result) throw new AppError(ErrorNames.CONFLICT, 409, 'Konto nie udostępnia danych szkicu.');
        return result;
    }

    static async getListingDetails(integrationId: string, listingId: string, translate?: boolean) {
        const { externalId, integration, adapter } = await this.loadLinkedOffer(integrationId, listingId);
        if (!adapter.getListingDetails) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Podgląd ofert tego kanału nie jest jeszcze obsługiwany.');
        }
        return adapter.getListingDetails(buildMarketplaceConnectionContext(integration), externalId, translate);
    }

    static async getListingEditOptions(integrationId: string, listingId: string) {
        const { externalId, integration, adapter, managed } = await this.loadLinkedOffer(integrationId, listingId);
        if (!adapter.getListingEditOptions) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Edycja ofert tego kanału nie jest jeszcze dostępna.');
        }
        return adapter.getListingEditOptions(buildMarketplaceConnectionContext(integration), externalId, managed);
    }

    static async getListingEditCategories(integrationId: string, listingId: string, languageId?: string) {
        const { integration, adapter } = await this.loadLinkedOffer(integrationId, listingId);
        if (!adapter.getListingEditCategories) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Edycja kategorii ofert tego kanału nie jest jeszcze dostępna.');
        }
        return adapter.getListingEditCategories(buildMarketplaceConnectionContext(integration), languageId);
    }

    static async getListingEditFeatures(integrationId: string, listingId: string) {
        const { externalId, integration, adapter } = await this.loadLinkedOffer(integrationId, listingId);
        if (!adapter.getListingEditFeatures) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Edycja cech ofert tego kanału nie jest jeszcze dostępna.');
        }
        return adapter.getListingEditFeatures(buildMarketplaceConnectionContext(integration), externalId);
    }

    static async updateListing(integrationId: string, listingId: string, userId: string, input: MarketplaceListingUpdate, sync?: ListingUpdateSync) {
        const { productId, externalId, integration, adapter, managed } = await this.loadLinkedOffer(integrationId, listingId);
        if (managed !== Boolean(sync)) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Oferty zarządzane przez Behemota edytuj w formularzu produktu.');
        }
        if ((sync?.content?.weight !== undefined && integration.channel !== 'ERLI')
            || (sync?.content?.producer !== undefined && integration.channel !== 'EMAG')) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Przekazane dane produktu nie są obsługiwane przez ten kanał.');
        }
        if (!adapter.updateListing || !adapter.getListingDetails) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Edycja ofert tego kanału nie jest jeszcze dostępna.');
        }
        const context = buildMarketplaceConnectionContext(integration);
        const update = adapter.updateListing.bind(adapter);
        const details = await this.withListingMutation(listingId, productId, integrationId, externalId,
            () => update(context, externalId, input, sync));
        const updated = details ?? await adapter.getListingDetails(context, externalId);
        const snapshot = marketplaceListingSnapshot(updated);
        if (managed && input.grossPrice !== undefined && (snapshot.currency !== 'PLN' || Number(snapshot.price) !== Number(input.grossPrice))) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Marketplace nie potwierdził oczekiwanej ceny w PLN.');
        }
        const confirmed: Partial<MarketplaceListingSnapshot> = {};
        if (input.reference !== undefined) confirmed.sku = snapshot.sku;
        if (input.ean !== undefined) confirmed.ean = snapshot.ean;
        if (input.grossPrice !== undefined) {
            confirmed.price = snapshot.price;
            confirmed.currency = snapshot.currency;
        }
        if (input.quantity !== undefined) confirmed.quantity = String(input.quantity);
        if (sync?.content?.title || input.title !== undefined || input.emag?.title !== undefined) confirmed.title = snapshot.title;
        if (sync?.content?.description || input.description !== undefined || input.allegro?.description || input.emag?.description !== undefined || input.erli?.description !== undefined) {
            confirmed.description = snapshot.description;
        }
        if (input.summary !== undefined) confirmed.summary = snapshot.summary;
        if (input.categoryId || input.allegro?.categoryId) confirmed.category = snapshot.category;
        if (input.categoryId || input.allegro?.categoryId || input.allegro?.parameters || input.emag?.parameters || input.erli?.parameters || input.featureValues) {
            confirmed.parameters = snapshot.parameters;
        }
        if (sync?.content?.images || input.coverImageId || input.emag?.gallery || input.erli?.gallery) confirmed.images = snapshot.images;
        if (Object.keys(confirmed).length) {
            const saved = await MarketplaceOffersRepository.updateMarketplaceSnapshot(integrationId, listingId, externalId, confirmed)
                .catch((error: unknown) => appWinston.error(`Could not update the marketplace snapshot for listing ${listingId}`, error));
            if (managed && saved !== 1) throw new AppError(ErrorNames.CONFLICT, 409, 'Nie udało się zapisać potwierdzonych danych oferty.');
        }
        await createAuditLog({
            userId, entityName: ENTITIES.INTEGRATION, entityId: integrationId, action: ACTIONS.UPDATE,
            operationStatus: 'SUCCESS', dataBefore: null, dataAfter: { listingId, ...input, ...(sync?.content && { content: sync.content }) },
            comment: 'Zapisano zmiany w powiązanej ofercie.',
        });
        return updated;
    }

    static async updateListingImage(integrationId: string, listingId: string, userId: string, change: { file: UploadedFile } | { imageId: string }) {
        const { productId, externalId, integration, adapter, managed } = await this.loadLinkedOffer(integrationId, listingId);
        if (managed) throw new AppError(ErrorNames.CONFLICT, 409, 'Nie można zmieniać zdjęć oferty zarządzanej przez Behemota.');
        if (!adapter.updateListingImage) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Edycja zdjęć ofert tego kanału nie jest jeszcze dostępna.');
        }
        if ('file' in change) await validateImageSignature(change.file);
        const update = adapter.updateListingImage.bind(adapter);
        const images = await this.withListingMutation(listingId, productId, integrationId, externalId,
            () => update(buildMarketplaceConnectionContext(integration), externalId, change));
        await createAuditLog({
            userId, entityName: ENTITIES.INTEGRATION, entityId: integrationId, action: ACTIONS.UPDATE,
            operationStatus: 'SUCCESS', dataBefore: null,
            dataAfter: { listingId, ...('imageId' in change ? { imageId: change.imageId } : {}) },
            comment: 'file' in change ? 'Dodano zdjęcie powiązanej oferty.' : 'Usunięto zdjęcie powiązanej oferty.',
        });
        const urls = images.images.map(({ url }) => url);
        await MarketplaceOffersRepository.updateMarketplaceSnapshot(integrationId, listingId, externalId, {
            images: urls.length ? JSON.stringify(urls) : null,
        }).catch((error: unknown) => appWinston.error(`Could not update the marketplace snapshot for listing ${listingId}`, error));
        return images;
    }

    private static async loadLinkedOffer(integrationId: string, listingId: string) {
        const listing = await MarketplaceOffersRepository.findLinkedListing(integrationId, listingId);
        if (!listing?.externalId) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono powiązanej oferty.');
        }
        const { integration, adapter } = await loadOffersIntegration(integrationId, listing.channel);
        return { productId: listing.productId, externalId: listing.externalId, integration, adapter, managed: !listing.product.isLegacy && listing.product.isManagedByBehemot };
    }
}
