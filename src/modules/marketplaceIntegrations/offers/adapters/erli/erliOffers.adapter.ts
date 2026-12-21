import { setTimeout as delay } from 'node:timers/promises';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { getErliOfferId } from '../../../providers/erli/erli.identifiers';
import { requireErliConnection } from '../../../providers/erli/erliConnection';
import type { ListingUpdateSync, MarketplaceListingCategoriesQuery, MarketplaceListingDeletion, MarketplaceListingDeletionTarget, MarketplaceListingDraft, MarketplaceListingDraftResult, MarketplaceOffersAdapter, MarketplaceListingsPage, MarketplaceListingsPageOptions, MarketplacePublicationResult } from '../../types/offers.types';
import type { MarketplaceListingSetupParameters } from '../../types/offers.response.types';
import type { MarketplaceListingUpdate } from '../../types/offers.request.types';
import { ErliOffersApiClient } from './erliOffers.apiClient';
import { ErliExternalAttributesSchema, ErliOffersQuerySchema, type ErliOfferDetails } from './erliOffers.schema';
import { mapErliListingEditOptions, mapErliOfferDetails, mapErliOfferPreview, mapErliPublicationStatus } from './erliOffers.mapper';
import { buildErliOfferPatch, erliProductDescription } from './editing/erliOfferUpdate';
import { buildErliParameterPatch, loadErliCategoryParameters, mapErliCategoryAttributeDefinition } from './editing/erliOfferParameters';
import { getErliConfirmationError } from './editing/erliOfferConfirmation';

const confirmationTimeoutMs = 40_000;
const confirmationIntervalMs = 3_000;

function erliOfferUrl(offer: Pick<ErliOfferDetails, 'archived' | 'slug' | 'marketplaceId' | 'status'>) {
    return offer.status === 'active' && !offer.archived && offer.slug && offer.marketplaceId
        ? `https://erli.pl/produkt/${encodeURIComponent(offer.slug)},${offer.marketplaceId}`
        : null;
}

function isErliDraftProcessing(offer: ErliOfferDetails) {
    return !offer.images.length || offer.buyableProblems.some((problem) => problem === 'image' || problem === 'delivery');
}

export class ErliOffersAdapter implements MarketplaceOffersAdapter {
    async prepareListingDeletion(context: MarketplaceConnectionContext, listing: MarketplaceListingDeletionTarget): Promise<MarketplaceListingDeletion> {
        const { baseUrl, apiKey } = requireErliConnection(context);
        const externalId = listing.externalId ?? getErliOfferId(listing.id);
        const read = () => ErliOffersApiClient.getOffer(baseUrl, apiKey, externalId).catch((error: unknown) => {
            if (error instanceof AppError && error.statusCode === 404) return null;
            throw error;
        });
        const offer = await read();
        if (!offer) return { kind: 'deleted' };
        if (!listing.externalId && offer.sku !== listing.sku) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Nie udało się potwierdzić, że oferta ERLI należy do tego produktu.');
        }
        if (offer.archived) return { kind: 'publication', publicationStatus: 'ENDED' };

        return async () => {
            try {
                await ErliOffersApiClient.updateOffer(baseUrl, apiKey, externalId, { archived: true });
            } catch (error) {
                if (!(error instanceof AppError && error.statusCode === 404)) throw error;
            }
            const current = await read();
            if (!current) return { kind: 'deleted' };
            if (!current.archived) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'ERLI nie potwierdziło archiwizacji oferty. Ponów usuwanie produktu.');
            }
            return { kind: 'publication', publicationStatus: 'ENDED' };
        };
    }

    async createListingDraft(context: MarketplaceConnectionContext, draft: MarketplaceListingDraft): Promise<MarketplaceListingDraftResult> {
        if (draft.defaults.channel !== 'ERLI') throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Nieprawidłowe ustawienia ERLI.');
        const { baseUrl, apiKey } = requireErliConnection(context);
        const externalId = getErliOfferId(draft.id);
        const read = () => ErliOffersApiClient.getOffer(baseUrl, apiKey, externalId).catch((error: unknown) => {
            if (error instanceof AppError && error.statusCode === 404) return null;
            throw error;
        });
        const confirm = async (offer: ErliOfferDetails | null) => {
            const publicationStatus = offer ? mapErliPublicationStatus(offer) : 'UNKNOWN';
            const processing = offer && publicationStatus === 'INACTIVE' && isErliDraftProcessing(offer);
            if (publicationStatus === 'UNKNOWN' || processing) {
                await draft.waitForConfirmation(confirmationIntervalMs, 60_000);
            }
            if (!offer || publicationStatus === 'UNKNOWN') {
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 503, 'ERLI nie potwierdziło jeszcze utworzenia szkicu.');
            }
            if (offer.sku !== (draft.submittedSku ?? draft.sku)) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Nie udało się potwierdzić SKU szkicu ERLI.');
            }
            return { externalId, externalUrl: erliOfferUrl(offer), publicationStatus,
                error: processing ? 'ERLI nie potwierdziło zdjęć lub dostawy szkicu w ciągu minuty.'
                    : publicationStatus !== 'INACTIVE' ? 'Oferta ERLI ma inny stan niż szkic.' : undefined };
        };
        const existing = await read();
        if (existing && !draft.submissionStarted) throw new AppError(ErrorNames.CONFLICT, 409, 'Identyfikator szkicu jest już zajęty w ERLI.');
        if (existing || draft.submissionAccepted) return confirm(existing);

        const dispatchTime = draft.defaults.defaults.dispatchTime;
        if (!dispatchTime) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Ustaw domyślny czas wysyłki dla konta ERLI.');
        const { categoryId, shippingRateId, parameters } = draft.settings;
        const shippingRates = shippingRateId ? await ErliOffersApiClient.listShippingRates(baseUrl, apiKey) : [];
        const shippingRate = shippingRates.find(({ id }) => id === shippingRateId);
        if (shippingRateId && !shippingRate) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybrany cennik dostawy jest już niedostępny na tym koncie ERLI.');
        }
        const { attributes } = parameters.length
            ? await ErliOffersApiClient.getCategoryAttributes(baseUrl, apiKey, Number(categoryId))
            : { attributes: [] };
        const definitions = new Map(attributes.map((field) => [String(field.id), field]));
        const draftAttributes = parameters.map(({ id, value }, index) => {
            const field = definitions.get(id);
            const base = { source: 'marketplace', id, index };
            const type = field?.type;
            switch (type) {
                case 'dictionary': return { ...base, type, values: value.valuesIds?.map((choice) => ({ id: choice })) };
                case 'number': return { ...base, type, unit: field?.unit ?? undefined, values: value.values?.map(Number) };
                case 'range': return { ...base, type, unit: field?.unit ?? undefined, values: value.rangeValue && { from: Number(value.rangeValue.from), to: Number(value.rangeValue.to) } };
                case 'string': return { ...base, type, values: value.values };
                default: return { ...base, type };
            }
        });
        const attributesResult = ErliExternalAttributesSchema.safeParse(draftAttributes);
        if (!attributesResult.success) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nieprawidłowe wartości parametrów ERLI.');
        }

        await draft.setSubmissionStarted(true);
        await ErliOffersApiClient.createDraft(baseUrl, apiKey, externalId, {
            name: draft.title, sku: draft.sku, ean: draft.ean ?? undefined,
            price: Math.round(Number(draft.grossPrice) * 100), stock: draft.quantity, status: 'inactive', dispatchTime,
            weight: draft.weight === null ? undefined : Math.round(Number(draft.weight) * 1000),
            deliveryPriceList: shippingRate?.name,
            images: [...new Set([...draft.images, ...draft.descriptionImages])].map((url) => ({ url })),
            description: { sections: erliProductDescription(draft.description, draft.descriptionImages) },
            externalCategories: [{ source: 'marketplace', breadcrumb: [{ id: categoryId }], index: 0 }],
            externalAttributes: attributesResult.data ?? [],
        });
        await draft.markSubmissionAccepted();
        return confirm(await read());
    }

    async getListingCreationCategories(context: MarketplaceConnectionContext, { cursor, includeBranches }: MarketplaceListingCategoriesQuery) {
        const { baseUrl, apiKey } = requireErliConnection(context);
        const limit = 50;
        const page = await ErliOffersApiClient.listCategories(baseUrl, apiKey, limit, cursor);
        const lastId = page.at(-1)?.id;
        if (lastId !== undefined && cursor !== undefined && lastId <= cursor) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'ERLI nie przesunęło kursora kategorii.');
        }
        return {
            categories: page.filter(({ id, leaf }) => id !== 0 && (includeBranches || leaf)).map(({ id, name, breadcrumb, leaf }) => {
                const parents = breadcrumb.filter((entry) => entry.id !== 0 && entry.id !== id);
                const path = [...parents.map((entry) => entry.name), name].join(' › ');
                const parentId = parents.at(-1)?.id;
                return { id: String(id), name: includeBranches ? name : path, leaf, path, parentId: parentId === undefined ? null : String(parentId) };
            }),
            nextCursor: page.length >= limit ? lastId ?? null : null,
        };
    }

    async getListingCreationParameters(context: MarketplaceConnectionContext, categoryId: string): Promise<MarketplaceListingSetupParameters> {
        const id = Number(categoryId);
        if (!/^[1-9]\d*$/.test(categoryId) || !Number.isSafeInteger(id)) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Nieprawidłowa kategoria ERLI.');
        }
        const { baseUrl, apiKey } = requireErliConnection(context);
        const { attributes, dictionaries } = await ErliOffersApiClient.getCategoryAttributes(baseUrl, apiKey, id);
        const dictionaryById = new Map(dictionaries.map((item) => [item.id, item]));
        return {
            parameters: attributes.map((definition) => {
                const field = mapErliCategoryAttributeDefinition(definition, dictionaryById.get(definition.id));
                return { ...field, editable: field.type !== 'dictionary' || field.dictionary.length > 0 };
            }),
            warnings: [],
        };
    }

    getListingShippingRates(context: MarketplaceConnectionContext) {
        const { baseUrl, apiKey } = requireErliConnection(context);
        return ErliOffersApiClient.listShippingRates(baseUrl, apiKey);
    }

    async setListingPublication(context: MarketplaceConnectionContext, externalId: string, status: 'ACTIVE' | 'ENDED'): Promise<MarketplacePublicationResult> {
        const { baseUrl, apiKey } = requireErliConnection(context);
        const targetStatus = status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE';
        const current = await this.getListingPublication(context, externalId);
        if (current.publicationStatus === 'ENDED') {
            return { ...current, error: 'Oferta jest zarchiwizowana w ERLI.' };
        }
        if (current.publicationStatus === targetStatus) {
            return current;
        }

        await ErliOffersApiClient.updateOffer(baseUrl, apiKey, externalId, { status: status === 'ACTIVE' ? 'active' : 'inactive' });
        const deadline = Date.now() + confirmationTimeoutMs;
        let confirmed = await this.getListingPublication(context, externalId);
        while (confirmed.publicationStatus !== targetStatus && confirmed.publicationStatus !== 'ENDED'
            && Date.now() + confirmationIntervalMs < deadline) {
            await delay(confirmationIntervalMs);
            confirmed = await this.getListingPublication(context, externalId);
        }
        if (confirmed.publicationStatus !== targetStatus) {
            return { ...confirmed, error: 'ERLI nie potwierdziło zmiany statusu oferty. Sprawdź aktualny status przed ponowieniem.' };
        }
        return confirmed;
    }

    async getListingPublication(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplacePublicationResult> {
        const { baseUrl, apiKey } = requireErliConnection(context);
        const offer = await ErliOffersApiClient.getOffer(baseUrl, apiKey, externalId);
        return { publicationStatus: mapErliPublicationStatus(offer), externalUrl: erliOfferUrl(offer),
            operationId: null, retryAfterMs: 0, error: null };
    }

    async getListingPreview(context: MarketplaceConnectionContext, externalId: string) {
        const { baseUrl, apiKey } = requireErliConnection(context);
        return mapErliOfferPreview(await ErliOffersApiClient.getOffer(baseUrl, apiKey, externalId));
    }

    async getListingDetailsForSync(context: MarketplaceConnectionContext, externalId: string) {
        const { baseUrl, apiKey } = requireErliConnection(context);
        const offer = await ErliOffersApiClient.getOffer(baseUrl, apiKey, externalId);
        return {
            details: mapErliOfferDetails(offer), contentLanguage: 'pl',
            draftError: isErliDraftProcessing(offer) ? 'ERLI nadal nie potwierdza zdjęć lub dostawy szkicu.' : undefined,
        };
    }

    async getListingDetails(context: MarketplaceConnectionContext, externalId: string) {
        return (await this.getListingDetailsForSync(context, externalId)).details;
    }

    async getListingEditOptions(context: MarketplaceConnectionContext, externalId: string) {
        const { baseUrl, apiKey } = requireErliConnection(context);
        const offer = await ErliOffersApiClient.getOffer(baseUrl, apiKey, externalId);
        if (offer.archived || offer.frozen?.externalAttributes) {
            return mapErliListingEditOptions(offer, null, null);
        }
        try {
            const { options } = await loadErliCategoryParameters(baseUrl, apiKey, offer);
            return mapErliListingEditOptions(offer, options, null);
        } catch (error) {
            if (!(error instanceof AppError)) throw error;
            return mapErliListingEditOptions(offer, null, error.message);
        }
    }

    async updateListing(context: MarketplaceConnectionContext, externalId: string, input: MarketplaceListingUpdate, sync?: ListingUpdateSync) {
        const { baseUrl, apiKey } = requireErliConnection(context);
        const parameters = input.erli?.parameters;
        const offer = await ErliOffersApiClient.getOffer(baseUrl, apiKey, externalId);
        if (sync && input.grossPrice !== undefined && offer.currency !== 'PLN') {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Oferta ERLI nie jest rozliczana w PLN.');
        }
        if (sync?.confirmation?.channel === 'ERLI') {
            if (offer.archived) throw new AppError(ErrorNames.CONFLICT, 409, 'Oferta ERLI została zarchiwizowana.');
            const error = getErliConfirmationError(offer, sync.confirmation.patch, parameters, sync.confirmation.parameterNames);
            if (!error) return mapErliOfferDetails(offer);
            return sync.waitForConfirmation(sync.confirmation, confirmationIntervalMs, error);
        }
        const offerPatch = buildErliOfferPatch(offer, input, sync?.content);
        if (!parameters && Object.keys(offerPatch).length === 0) {
            if (sync) return mapErliOfferDetails(offer);
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Przekazane wartości są już zapisane w ofercie ERLI.');
        }
        const parameterPatch = parameters ? await buildErliParameterPatch(baseUrl, apiKey, offer, parameters) : undefined;
        const patch = { ...offerPatch, externalAttributes: parameterPatch?.externalAttributes };
        const parameterNames = parameterPatch?.parameterNames;
        if (sync && !getErliConfirmationError(offer, patch, parameters, parameterNames)) return mapErliOfferDetails(offer);
        await ErliOffersApiClient.updateOffer(baseUrl, apiKey, externalId, patch);
        if (sync) return sync.waitForConfirmation({ channel: 'ERLI', patch, parameterNames }, confirmationIntervalMs);

        const deadline = Date.now() + confirmationTimeoutMs;
        let remainingMs = confirmationTimeoutMs;
        let confirmationError: string | undefined;
        while (remainingMs > 0) {
            try {
                const current = await ErliOffersApiClient.getOffer(baseUrl, apiKey, externalId, {
                    timeoutMs: Math.min(10_000, remainingMs),
                });
                confirmationError = getErliConfirmationError(current, patch, parameters, parameterNames);
                if (!confirmationError) return mapErliOfferDetails(current);
            } catch (error) {
                if (!(error instanceof AppError)) throw error;
                if (error.statusCode !== 502) {
                    throw new AppError(error.name, error.statusCode,
                        `ERLI przyjęło zapis, ale odczyt potwierdzenia się nie powiódł. ${error.message}`);
                }
            }
            if (Date.now() + confirmationIntervalMs >= deadline) break;
            await delay(confirmationIntervalMs);
            remainingMs = deadline - Date.now();
        }
        throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502,
            confirmationError ?? 'ERLI przyjęło zapis, ale nie udało się odczytać danych oferty. Sprawdź aktualne dane przed ponowieniem zapisu.');
    }

    async getListings(context: MarketplaceConnectionContext, options: MarketplaceListingsPageOptions = {}): Promise<MarketplaceListingsPage> {
        const { baseUrl, apiKey } = requireErliConnection(context);
        const query = ErliOffersQuerySchema.parse(options);
        const offers = await ErliOffersApiClient.getOffers(baseUrl, apiKey, query);

        // ERLI uses the last marketplaceId as a numeric cursor, rather than a row offset.
        let lastMarketplaceId = query.offset;
        for (const offer of offers) {
            if (offer.marketplaceId <= lastMarketplaceId) {
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'ERLI zwróciło nieprawidłową paginację ofert.');
            }
            lastMarketplaceId = offer.marketplaceId;
        }
        const hasNextPage = offers.length === query.limit;

        return {
            listings: offers.map((offer) => ({
                externalId: offer.externalId,
                externalReference: offer.sku ?? null,
                externalUrl: erliOfferUrl(offer),
                publicationStatus: mapErliPublicationStatus(offer),
            })),
            totalCount: null,
            nextOffset: hasNextPage ? lastMarketplaceId : null,
        };
    }
}
