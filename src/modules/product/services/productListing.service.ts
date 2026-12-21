import { randomUUID } from 'node:crypto';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { appWinston } from '../../../config/logger/appWinston';
import { createAuditLog } from '../../../infrastructure/audit/auditLogger';
import { translateWithLibreTranslate } from '../../../infrastructure/libretranslate/libreTranslate.adapter';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { MarketplaceOffersService } from '../../marketplaceIntegrations/offers/services/offers.service';
import { listingPriceUpdate, mergeListingUpdate, supportsManagedListingUpdate, validateListingUpdate } from '../../marketplaceIntegrations/offers/services/managedListingUpdate';
import { compareManagedListing, listingContentChanges } from '../../marketplaceIntegrations/offers/services/managedListingState';
import { getAllegroOfferReference } from '../../marketplaceIntegrations/providers/allegro/allegro.identifiers';
import { loadOffersIntegration } from '../../marketplaceIntegrations/providers/marketplaceConnection';
import type { ProductResponse } from '../types/product.response.types';
import { PRODUCT_OPERATION_TIMEOUT_MS } from '../constants/productOperations';
import { ProductRepository } from '../repositories/productRepository';
import { hasPendingListingUpdate, PendingDraftCreationSchema, PendingListingUpdateSchema } from '../schemas/pendingListingOperation.schema';
import { enqueueProductListingDrafts, enqueueProductListingUpdates, getInitialProductListingDraftJobData, getProductListingJobState } from '../jobs/productListing.queue';
import type { ProductRecord, ProductListingDraftJobData, ProductListingSyncJobData, ProductListingUpdate, ProductDraftRetry } from '../types/product.types';
import { ProductListingRepository } from '../repositories/productListingRepository';
import type { CreateProductDTO, ProductListingChanges, ProductListingCreationDTO, RetryProductListingDTO, RetryProductListingUpdateDTO } from '../types/product.request.types';

export class ProductListingService {
    static async translateListingErrors(externalListings: ProductResponse['externalListings']) {
        const listings = externalListings.filter(({ lastError }) => lastError);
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

    static async getListingDraftSettings(product: ProductRecord, listingId: string) {
        const listing = this.getManagedListingForRetry(product, listingId);
        if (listing.externalId) throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic ma już identyfikator. Sprawdź go ponownie.');
        const draft = await this.readListingDraftSettings(product.id, listingId);
        return {
            hasSettings: draft.settings?.integrationId === listing.integrationId,
            settings: draft.settings?.integrationId === listing.integrationId ? draft.settings : null,
            allegroReference: listing.integration.channel === 'ALLEGRO' && draft.submissionStarted ? getAllegroOfferReference(listing.id) : null,
        };
    }

    private static async ensureListingJobStopped(kind: 'draft' | 'update', listingId: string, updatedAt: Date, attemptId?: string) {
        const state = await getProductListingJobState(kind, listingId, attemptId).catch(() => {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 503, 'Nie udało się sprawdzić zlecenia w kolejce. Spróbuj ponownie później.');
        });
        if (state === 'completed' || state === 'failed') return;
        const timeout = kind === 'draft' ? 30_000 : PRODUCT_OPERATION_TIMEOUT_MS;
        if (state === 'unknown' && Date.now() - updatedAt.getTime() >= timeout) return;
        throw new AppError(ErrorNames.CONFLICT, 409, 'Zadanie jest jeszcze w toku. Poczekaj na wynik zlecenia.');
    }

    static async prepareDraftRetry(product: ProductRecord, listingId: string, input: RetryProductListingDTO, userId?: string) {
        const productId = product.id;
        const listing = this.getManagedListingForRetry(product, listingId);
        if (listing.externalId) {
            if (input.settings || input.price !== undefined) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic ma już identyfikator. Odśwież produkt i popraw powiązaną ofertę.');
            }
            const connection = await loadOffersIntegration(listing.integrationId, listing.integration.channel);
            const error = await this.verifyListingDraft(product, listing, listing.externalId, connection);
            const saved = await ProductListingRepository.saveDraftVerification(listingId, listing.externalId, listing.updatedAt, product.version, error);
            if (!saved.count) throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic lub produkt zmienił się. Odśwież dane.');
            await createAuditLog({
                userId, entityName: ENTITIES.PRODUCT, entityId: productId, action: ACTIONS.UPDATE,
                operationStatus: error ? 'FAILED' : 'SUCCESS', comment: error ?? 'Potwierdzono dane istniejącego szkicu.',
                dataBefore: { listingId, lastError: listing.lastError }, dataAfter: { listingId, lastError: error ?? null },
            });
            return null;
        }
        let draft = await this.readListingDraftSettings(productId, listingId);
        if (listing.syncStatus === 'PENDING') {
            await this.ensureListingJobStopped('draft', listingId, draft.updatedAt, draft.attemptId);
            const abandoned = await ProductListingRepository.markAbandonedListingDraft(listingId, draft.attemptId, draft.updatedAt);
            if (!abandoned.count) throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic się zmienił. Odśwież produkt.');
            draft = await this.readListingDraftSettings(productId, listingId);
        }
        const settings = input.settings ?? draft.settings;
        if (!settings || settings.integrationId !== listing.integrationId) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Brakuje zapisanych ustawień szkicu. Poproś administratora o pomoc.');
        }
        const [integration] = await ProductListingRepository.findDraftIntegrations([settings.integrationId]);
        if (!integration) throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Konto jest wyłączone lub nie obsługuje tworzenia szkiców.');
        MarketplaceOffersService.validateListingDraftSettings(integration, settings);
        return {
            retry: { listingId, settings, submissionStarted: draft.submissionStarted, submittedSku: draft.submittedSku, updatedAt: draft.updatedAt },
            confirmMissingAllegroDraft: listing.integration.channel === 'ALLEGRO' && input.confirmMissingAllegroDraft,
        };
    }

    static async retryListingDraft(productId: string, retry: ProductDraftRetry, confirmMissingAllegroDraft?: boolean, userId?: string) {
        const reserved = await ProductListingRepository.reserveListingDraftRetry(productId, retry);
        await this.enqueueReservedListingDrafts([{ ...reserved, requestedByUserId: userId, confirmMissingAllegroDraft }]);
    }

    static async verifyListingDraft(
        product: ProductRecord, listing: ProductRecord['externalListings'][number], externalId: string,
        connection: Awaited<ReturnType<typeof loadOffersIntegration>>,
    ) {
        const result = await MarketplaceOffersService.getListingDraftDetails(connection, externalId);
        const { details, contentLanguage, draftError } = result;
        const draft = PendingDraftCreationSchema.safeParse(listing.pendingOperation);
        const differences = compareManagedListing(product, {
            listing: { ...listing, publicationStatus: 'INACTIVE' },
            expectedCategory: draft.data?.draftCreation.settings.categoryId,
            details, contentLanguage, verifyDraft: true,
        });
        const error = draftError ?? details.messages.find(({ type }) => type === 'error')?.message
            ?? (details.publicationStatus !== 'INACTIVE' ? 'Oferta nie ma statusu szkicu.' : undefined)
            ?? (!product.price || product.quantity === null ? 'Uzupełnij cenę i stan produktu.' : undefined)
            ?? (differences.length ? `Nie potwierdzono danych szkicu: ${differences.map(({ field }) => field).join(', ')}.` : undefined);
        return error;
    }

    private static getManagedListingForRetry(product: ProductRecord, listingId: string) {
        const listing = product.externalListings.find(({ id }) => id === listingId);
        if (!listing) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono oferty dla tego produktu.');
        const canRetry = listing.externalId
            ? listing.syncStatus === 'FAILED' && PendingDraftCreationSchema.safeParse(listing.pendingOperation).success
                && !hasPendingListingUpdate(listing.pendingOperation)
            : listing.syncStatus === 'FAILED' || listing.syncStatus === 'PENDING';
        if (product.deletionStartedAt || product.isLegacy || !canRetry || listing.integration.channel === 'PRESTASHOP') {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Ta oferta nie jest dostępna do ponowienia.');
        }
        return listing;
    }

    private static async readListingDraftSettings(productId: string, listingId: string) {
        const listing = await ProductListingRepository.findPendingDraft(productId, listingId);
        if (!listing) throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic się zmienił. Odśwież produkt.');
        const operation = PendingDraftCreationSchema.safeParse(listing.pendingOperation);
        if (operation.success) return { ...operation.data.draftCreation, updatedAt: listing.updatedAt };
        const previous = await getInitialProductListingDraftJobData(listingId).catch(() => undefined);
        return {
            settings: previous?.settings ?? null, submissionStarted: previous ? Boolean(previous.submissionStarted) : true,
            attemptId: listingId, submittedSku: undefined, updatedAt: listing.updatedAt,
        };
    }

    private static async enqueueReservedListingDrafts(drafts: ProductListingDraftJobData[]) {
        try {
            await enqueueProductListingDrafts(drafts);
            return true;
        } catch (error) {
            appWinston.error('Nie udało się dodać szkiców produktu do kolejki.', error);
            await ProductListingRepository.failListingDrafts(drafts, 'Nie udało się dodać szkicu do kolejki.');
            return false;
        }
    }

    static async prepareDraftIntegrations(
        fitments: NonNullable<CreateProductDTO['productFitments']>, creation?: ProductListingCreationDTO, allAccounts = false,
    ) {
        const settings = new Map(creation?.integrations.map((integration) => [integration.integrationId, integration]));
        const emagTranslations = creation?.emagTranslations;
        const integrations = await ProductListingRepository.findDraftIntegrations(allAccounts ? undefined : [...settings.keys()]);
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
            MarketplaceOffersService.validateListingDraftSettings(integration, listingSettings);
            return { ...integration, settings: listingSettings };
        });
    }

    static async enqueueNewDrafts(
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

    static async prepareDraftRetries(productId: string, failed: ProductRecord['externalListings']) {
        const draftRetries: ProductDraftRetry[] = [];
        for (const listing of failed) {
            if (listing.externalId || !listing.integration.isEnabled || listing.fitments.length !== 1) continue;
            const draft = PendingDraftCreationSchema.safeParse(listing.pendingOperation).data?.draftCreation
                ?? await this.readListingDraftSettings(productId, listing.id);
            if (!draft.settings || draft.settings.integrationId !== listing.integrationId) continue;
            draftRetries.push({
                listingId: listing.id, updatedAt: listing.updatedAt, settings: draft.settings,
                submissionStarted: draft.submissionStarted, submittedSku: draft.submittedSku,
            });
        }
        return draftRetries;
    }

    static async prepareListingUpdates(
        product: ProductRecord, price: number, changes: ProductListingChanges, userId?: string,
        { retryFailures, retryPriceId }: { retryFailures?: boolean; retryPriceId?: string } = {},
    ) {
        const managed = !product.isLegacy;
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
            const { id, integrationId, integration } = listing;
            const change = inputs.get(id);
            const retry = retryFailures && listing.syncStatus === 'FAILED' && integration.isEnabled && supportsManagedListingUpdate(integration.channel);
            if (!retry && !priceChanged && !change && id !== retryPriceId) continue;
            inputs.delete(id);
            if (!integration.isEnabled || listing.syncStatus === 'PENDING' || !supportsManagedListingUpdate(integration.channel, change)) {
                throw new AppError(ErrorNames.CONFLICT, 409, `Nie można teraz edytować oferty na koncie ${integration.name}.`);
            }
            let pendingInput: ProductListingUpdate['input'] | undefined;
            const saved = listing.pendingOperation;
            if (listing.syncStatus === 'FAILED' && hasPendingListingUpdate(saved)) {
                const operation = PendingListingUpdateSchema.safeParse(saved);
                if (!operation.success) throw new AppError(ErrorNames.CONFLICT, 409, 'Nie udało się odczytać poprzedniej aktualizacji. Odśwież produkt.');
                pendingInput = operation.data.pendingUpdate.input;
            }
            const input = pendingInput && change ? mergeListingUpdate(pendingInput, change) : change ?? pendingInput;
            if (retry && !change) {
                // Retry in the worker so an unavailable account cannot stop updates on other accounts.
                const resendPrice = priceChanged || input?.grossPrice !== undefined;
                if (input || resendPrice || PendingDraftCreationSchema.safeParse(listing.pendingOperation).success) {
                    updates.set(id, { ...input, ...(resendPrice && { grossPrice: price.toFixed(2) }) });
                }
                continue;
            }
            const options = await MarketplaceOffersService.getListingEditOptions(integrationId, id);
            const grossPrice = listingPriceUpdate(options, price, integration.name, priceChanged, id === retryPriceId || pendingInput?.grossPrice !== undefined);
            if (!grossPrice && !input) continue;
            if (input) validateListingUpdate(options, input);
            updates.set(id, { ...input, ...(grossPrice && { grossPrice }) });
        }
        if (inputs.size) throw new AppError(ErrorNames.CONFLICT, 409, 'Wybrana oferta nie jest powiązana z produktem.');
        return updates;
    }

    static planListingUpdates(
        before: ProductRecord, after: Awaited<ReturnType<typeof ProductRepository.findAll>>[number],
        updates?: Map<string, ProductListingUpdate['input']>, userId?: string,
    ) {
        if (before.isLegacy) return [];
        const planned: ProductListingUpdate[] = [];
        const remaining = new Map(updates);
        for (const listing of after.externalListings) {
            if (!listing.externalId) continue;
            const { id, integrationId, integration } = listing;
            let input = remaining.get(id);
            remaining.delete(id);
            const content = listingContentChanges(before, after, listing);
            if (content) input = mergeListingUpdate(input ?? {}, { content });
            if (!input) continue;
            if (!userId) throw new AppError(ErrorNames.FORBIDDEN, 403, 'Zmiana ofert wymaga uprawnień do edycji integracji.');
            if (!integration.isEnabled || !supportsManagedListingUpdate(integration.channel)) {
                throw new AppError(ErrorNames.CONFLICT, 409, `Nie można teraz edytować oferty na koncie ${integration.name}.`);
            }
            planned.push({
                attemptId: randomUUID(), listingId: id, integrationId, requestedByUserId: userId,
                input,
            });
        }
        if (remaining.size) throw new AppError(ErrorNames.CONFLICT, 409, 'Powiązania ofert zmieniły się. Odśwież produkt.');
        return planned;
    }

    static async prepareListingCorrection(record: ProductRecord, listingId: string, userId: string, correction: RetryProductListingUpdateDTO) {
        const target = record.externalListings.find(({ id }) => id === listingId);
        if (record.isLegacy || !target?.externalId || target.syncStatus !== 'FAILED') {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Oferta nie ma konfliktu do rozwiązania. Odśwież produkt.');
        }
        const price = correction.price ?? record.price?.toNumber();
        if (!price) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Podaj dodatnią cenę produktu.');
        const changes = correction.input ? [{ listingId, input: correction.input }] : [];
        const updates = await this.prepareListingUpdates(record, price, changes, userId, { retryPriceId: correction.price !== undefined ? listingId : undefined });
        return { price, updates };
    }

    static async retryListingUpdate(productId: string, listingId: string, userId: string) {
        const listing = await ProductListingRepository.findListingUpdate(productId, listingId);
        const operation = PendingListingUpdateSchema.safeParse(listing?.pendingOperation);
        if (!listing || listing.syncStatus === 'SYNCED' || !operation.success) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Brak nieudanej aktualizacji do ponowienia.');
        }
        if (listing.syncStatus === 'PENDING') {
            const { attemptId } = operation.data.pendingUpdate;
            await this.ensureListingJobStopped('update', listingId, listing.updatedAt, attemptId);
            const [abandoned] = await ProductListingRepository.markAbandonedListingUpdate(productId, listingId, listing.updatedAt, attemptId);
            if (!abandoned) throw new AppError(ErrorNames.CONFLICT, 409, 'Oferta się zmieniła. Odśwież produkt.');
            listing.updatedAt = abandoned.updatedAt;
        }
        const { price, version } = listing.product;
        const { input } = operation.data.pendingUpdate;
        if (!price) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Podaj dodatnią cenę produktu.');
        const options = await MarketplaceOffersService.getListingEditOptions(listing.integrationId, listingId);
        const grossPrice = listingPriceUpdate(options, price.toNumber(), listing.integration.name, false, input.grossPrice !== undefined);
        if (grossPrice) input.grossPrice = grossPrice;
        const attemptId = randomUUID();
        const reserved = await ProductRepository.reserveListingUpdateRetry(productId, listingId, listing, { input, version, attemptId });
        if (!reserved.count) throw new AppError(ErrorNames.CONFLICT, 409, 'Oferta zmieniła się lub konto jest wyłączone.');
        await this.enqueueListingUpdates([{ attemptId, contentVersion: version, productId, listingId, requestedByUserId: userId, integrationId: listing.integrationId }]);
    }

    static async enqueueAfterUpdate(
        result: Awaited<ReturnType<typeof ProductRepository.update>>, userId?: string, emagTranslations?: ProductListingCreationDTO['emagTranslations'],
    ) {
        if (result.drafts.length) await this.enqueueNewDrafts(result, userId, emagTranslations);
        if (result.retriedDrafts.length) {
            await this.enqueueReservedListingDrafts(result.retriedDrafts.map((draft) => ({ ...draft, requestedByUserId: userId })));
        }
        if (result.updates.length) {
            await this.enqueueListingUpdates(result.updates.map(({ listingId, integrationId, attemptId, requestedByUserId }) => ({
                productId: result.product.id, listingId, integrationId, attemptId, requestedByUserId, contentVersion: result.product.version,
            })));
        }
    }

    private static async enqueueListingUpdates(updates: ProductListingSyncJobData[]) {
        try {
            await enqueueProductListingUpdates(updates);
        } catch (error) {
            appWinston.error('Nie udało się dodać aktualizacji ofert do kolejki.', error);
            await ProductListingRepository.failListingUpdates(updates, 'Nie udało się dodać aktualizacji do kolejki.');
        }
    }
}
