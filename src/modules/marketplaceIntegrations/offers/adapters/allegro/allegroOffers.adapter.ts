import { setTimeout as delay } from 'node:timers/promises';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { isDeepStrictEqual } from 'node:util';
import type { UploadedFile } from '../../../../../types/upload.types';
import { getAllegroOfferReference } from '../../../providers/allegro/allegro.identifiers';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import type { ListingUpdateSync, MarketplaceListingDeletion, MarketplaceListingDeletionTarget, MarketplaceListingDraft, MarketplaceListingDraftResult, MarketplaceOffersAdapter, MarketplaceListingsPage, MarketplaceListingsPageOptions, MarketplacePublicationResult } from '../../types/offers.types';
import { AllegroOffersApiClient } from './allegroOffers.apiClient';
import { AllegroOffersQuerySchema, AllegroPublicationOperationIdSchema } from './allegroOffers.schema';
import { AllegroAccessTokenProvider, requireAllegroIntegrationId } from '../../../providers/allegro/oAuth/allegroAccessToken.provider';
import { allegroOfferUrl, mapAllegroListingImages, mapAllegroOfferDetails, mapAllegroOfferPreview } from './allegroOffers.mapper';
import type { MarketplaceListingUpdate } from '../../types/offers.request.types';
import { loadAllegroEditorOptions } from './editing/allegroOfferEditOptions';
import { buildAllegroOfferPatch, prepareAllegroContent } from './editing/allegroOfferUpdate';
import { mapAllegroEditorParameters } from './editing/allegroOfferParameters';

export class AllegroOffersAdapter implements MarketplaceOffersAdapter {
    private static readonly editingOffers = new Set<string>();

    async prepareListingDeletion(context: MarketplaceConnectionContext, listing: MarketplaceListingDeletionTarget): Promise<MarketplaceListingDeletion> {
        const integrationId = requireAllegroIntegrationId(context.integrationId);
        const readPublication = (baseUrl: string, token: string, id: string) =>
            AllegroOffersApiClient.getOfferPublication(baseUrl, token, id).catch((error: unknown) => {
                if (error instanceof AppError && error.statusCode === 404) return null;
                throw error;
            });
        const offer = await AllegroAccessTokenProvider.withAccessToken(integrationId, async (baseUrl, token) => {
            let id = listing.externalId;
            if (!id) {
                const reference = getAllegroOfferReference(listing.id);
                const result = await AllegroOffersApiClient.getOffersByReference(baseUrl, token, reference);
                const matches = result.offers.filter(({ external }) => external?.id === reference);
                if (matches.length > 1) throw new AppError(ErrorNames.CONFLICT, 409, 'Allegro zwróciło kilka ofert z sygnaturą tego szkicu.');
                id = matches[0]?.id ?? null;
            }
            if (!id) return null;

            const current = await readPublication(baseUrl, token, id);
            return current ? { id, current } : null;
        });
        if (!offer) return { kind: 'deleted' };
        if (offer.current.operationId || offer.current.publicationStatus === 'ACTIVATING') {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Allegro nadal zmienia status oferty. Ponów usuwanie po zakończeniu operacji.');
        }
        if (offer.current.publicationStatus === 'ENDED') {
            return { kind: 'publication', publicationStatus: 'ENDED' };
        }

        return () => AllegroAccessTokenProvider.withAccessToken(integrationId, async (baseUrl, token) => {
            const { id } = offer;
            let current = await readPublication(baseUrl, token, id);
            const deadline = Date.now() + 40_000;
            while (current?.operationId) {
                if (Date.now() + current.retryAfterMs >= deadline) {
                    throw new AppError(ErrorNames.CONFLICT, 409, 'Allegro nadal zmienia status oferty. Ponów usuwanie po zakończeniu operacji.');
                }
                await delay(current.retryAfterMs);
                current = await AllegroOffersApiClient.getPublicationOperation(baseUrl, token, id, current.operationId);
            }
            if (!current) return { kind: 'deleted' };
            if (current.publicationStatus === 'INACTIVE') {
                try {
                    await AllegroOffersApiClient.deleteDraft(baseUrl, token, id);
                    return { kind: 'deleted' };
                } catch (error) {
                    if (!(error instanceof AppError) || ![409, 422].includes(error.statusCode)) throw error;
                    current = await readPublication(baseUrl, token, id);
                    if (!current) return { kind: 'deleted' };
                    if (current.operationId || current.publicationStatus === 'INACTIVE') throw error;
                }
            }
            if (current.publicationStatus === 'ENDED') return { kind: 'publication', publicationStatus: 'ENDED' };
            if (current.publicationStatus !== 'ACTIVE') {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Allegro nie potwierdziło aktualnego statusu oferty. Ponów usuwanie.');
            }

            await AllegroOffersApiClient.updateOffer(baseUrl, token, id, { publication: { status: 'ENDED' } });
            const confirmed = await readPublication(baseUrl, token, id);
            if (!confirmed) return { kind: 'deleted' };
            if (confirmed.operationId || confirmed.publicationStatus !== 'ENDED') {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Allegro nie potwierdziło zakończenia oferty. Ponów usuwanie.');
            }
            return { kind: 'publication', publicationStatus: 'ENDED' };
        });
    }

    async createListingDraft(context: MarketplaceConnectionContext, draft: MarketplaceListingDraft): Promise<MarketplaceListingDraftResult> {
        if (draft.defaults.channel !== 'ALLEGRO') throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Nieprawidłowe ustawienia Allegro.');
        const { shippingRateId, returnPolicyId, impliedWarrantyId, responsibleProducerId, safetyInformation } = draft.defaults.defaults;
        const reference = getAllegroOfferReference(draft.id);
        return AllegroAccessTokenProvider.withAccessToken(requireAllegroIntegrationId(context.integrationId), async (baseUrl, token) => {
            const result = await AllegroOffersApiClient.getOffersByReference(baseUrl, token, reference);
            const offers = result.offers.filter(({ external }) => external?.id === reference);
            if (offers.length > 1) throw new AppError(ErrorNames.CONFLICT, 409, 'Allegro zwróciło więcej niż jedną ofertę dla tego szkicu.');
            const confirm = async (id: string, current: MarketplacePublicationResult): Promise<MarketplaceListingDraftResult> => {
                const deadline = Date.now() + 40_000;
                while (current.operationId && !current.error && Date.now() + current.retryAfterMs < deadline) {
                    await delay(current.retryAfterMs);
                    current = await AllegroOffersApiClient.getPublicationOperation(baseUrl, token, id, current.operationId);
                }
                if (!current.publicationStatus || current.operationId) {
                    throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 503, current.error ?? 'Allegro nadal przygotowuje szkic.');
                }
                const publicationStatus = current.publicationStatus;
                return { externalId: id, externalUrl: current.externalUrl ?? null, publicationStatus,
                    error: publicationStatus === 'INACTIVE' ? current.error ?? undefined : 'Oferta Allegro ma inny stan niż szkic.' };
            };
            if (offers[0]) {
                if (!draft.submissionStarted) throw new AppError(ErrorNames.CONFLICT, 409, 'Sygnatura szkicu jest już zajęta w Allegro.');
                const { id } = offers[0];
                return confirm(id, await AllegroOffersApiClient.getOfferPublication(baseUrl, token, id));
            }
            if (draft.submissionStarted && !draft.confirmMissingAllegroDraft) {
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 503,
                    `Allegro nie potwierdziło utworzenia szkicu. Sprawdź sygnaturę ${reference} w panelu Allegro przed ponowieniem.`);
            }

            const { categoryId, parameters } = draft.settings;
            const category = { id: categoryId };
            const { parameters: definitions } = await AllegroOffersApiClient.getCategoryParameters(baseUrl, token, categoryId);
            const productParameterIds = new Set(definitions.filter(({ options }) => options.describesProduct).map(({ id }) => id));
            const fields = parameters.map(({ id, value }) => ({ id, ...value }));
            const gtin = definitions.find(({ name, options }) => options.describesProduct && /^(ean|gtin)(\s|$)/i.test(name));
            if (draft.ean && gtin && !fields.some(({ id }) => id === gtin.id)) {
                fields.push({ id: gtin.id, values: [draft.ean] });
            }
            const { images, description: sections } = await prepareAllegroContent(token, {
                images: draft.images, description: { html: draft.description, images: draft.descriptionImages },
            });
            const shipping = draft.settings.shippingRateId ?? shippingRateId;
            await draft.setSubmissionStarted(true);
            const offer = await AllegroOffersApiClient.createDraft(baseUrl, token, {
                name: draft.title, category, images, description: { sections },
                productSet: [{
                    product: { name: draft.title, category, images, parameters: fields.filter(({ id }) => productParameterIds.has(id)) },
                    ...(responsibleProducerId ? { responsibleProducer: { type: 'ID', id: responsibleProducerId } } : {}),
                    ...(safetyInformation ? { safetyInformation: { type: 'TEXT', description: safetyInformation } } : {}),
                }],
                parameters: fields.filter(({ id }) => !productParameterIds.has(id)),
                stock: { available: draft.quantity, unit: 'UNIT' },
                sellingMode: { format: 'BUY_NOW', price: { amount: draft.grossPrice, currency: 'PLN' } },
                publication: { status: 'INACTIVE' }, external: { id: reference },
                ...(shipping ? { delivery: { shippingRates: { id: shipping } } } : {}),
                ...(returnPolicyId || impliedWarrantyId ? { afterSalesServices: {
                    ...(returnPolicyId ? { returnPolicy: { id: returnPolicyId } } : {}),
                    ...(impliedWarrantyId ? { impliedWarranty: { id: impliedWarrantyId } } : {}),
                } } : {}),
            }, () => draft.setSubmissionStarted(false));
            return confirm(offer.id, offer.current);
        });
    }

    getListingCreationCategories(context: MarketplaceConnectionContext, { parentId }: { parentId?: string }) {
        return AllegroAccessTokenProvider.withAccessToken(requireAllegroIntegrationId(context.integrationId), async (baseUrl, token) => {
            const { categories } = await AllegroOffersApiClient.listCategories(baseUrl, token, parentId);
            return { categories, nextCursor: null };
        });
    }

    getListingCreationCategoryBranches(context: MarketplaceConnectionContext, parentIds: (string | undefined)[]) {
        return AllegroAccessTokenProvider.withAccessToken(requireAllegroIntegrationId(context.integrationId), (baseUrl, token) =>
            Promise.all(parentIds.map(async (parentId) => {
                const { categories } = await AllegroOffersApiClient.listCategories(baseUrl, token, parentId);
                return { categories, nextCursor: null };
            })));
    }

    getListingCreationParameters(context: MarketplaceConnectionContext, categoryId: string) {
        return AllegroAccessTokenProvider.withAccessToken(requireAllegroIntegrationId(context.integrationId), async (baseUrl, token) => {
            const { parameters: definitions } = await AllegroOffersApiClient.getCategoryParameters(baseUrl, token, categoryId);
            const productIds = new Set(definitions.filter(({ options }) => options.describesProduct).map(({ id }) => id));
            const parameters = mapAllegroEditorParameters(definitions, []).map(({ value: _value, displayValue: _displayValue, ...field }) => ({
                ...field, scope: productIds.has(field.id) ? 'product' as const : 'offer' as const,
            }));
            return { parameters, warnings: [] };
        });
    }

    getListingShippingRates(context: MarketplaceConnectionContext) {
        return AllegroAccessTokenProvider.withAccessToken(requireAllegroIntegrationId(context.integrationId), AllegroOffersApiClient.listShippingRates);
    }
    async setListingPublication(context: MarketplaceConnectionContext, externalId: string, status: 'ACTIVE' | 'ENDED') {
        return AllegroAccessTokenProvider.withAccessToken(requireAllegroIntegrationId(context.integrationId), (baseUrl, accessToken) =>
            AllegroOffersApiClient.setOfferPublication(baseUrl, accessToken, externalId, status),
        );
    }

    async getListingPublication(context: MarketplaceConnectionContext, externalId: string, operationId?: string) {
        const allegroOperationId = operationId === undefined ? undefined : AllegroPublicationOperationIdSchema.parse(operationId);
        return AllegroAccessTokenProvider.withAccessToken(requireAllegroIntegrationId(context.integrationId), (baseUrl, accessToken) =>
            allegroOperationId === undefined
                ? AllegroOffersApiClient.getOfferPublication(baseUrl, accessToken, externalId)
                : AllegroOffersApiClient.getPublicationOperation(baseUrl, accessToken, externalId, allegroOperationId),
        );
    }

    async getListingPreview(context: MarketplaceConnectionContext, externalId: string) {
        return AllegroAccessTokenProvider.withAccessToken(requireAllegroIntegrationId(context.integrationId), async (baseUrl, token) =>
            mapAllegroOfferPreview(await AllegroOffersApiClient.getOffer(baseUrl, token, externalId)),
        );
    }

    async getListingDetails(context: MarketplaceConnectionContext, externalId: string) {
        const integrationId = requireAllegroIntegrationId(context.integrationId);
        return AllegroAccessTokenProvider.withAccessToken(integrationId, async (baseUrl, accessToken) => {
            const offer = await AllegroOffersApiClient.getOffer(baseUrl, accessToken, externalId);
            const category = await AllegroOffersApiClient.getCategory(baseUrl, accessToken, offer.category.id);
            return mapAllegroOfferDetails(offer, category.name);
        });
    }

    async getListingEditOptions(context: MarketplaceConnectionContext, externalId: string) {
        return AllegroAccessTokenProvider.withAccessToken(requireAllegroIntegrationId(context.integrationId), async (baseUrl, token) => {
            const offer = await AllegroOffersApiClient.getOffer(baseUrl, token, externalId);
            return loadAllegroEditorOptions(baseUrl, token, offer);
        });
    }

    async updateListing(context: MarketplaceConnectionContext, externalId: string, input: MarketplaceListingUpdate, sync?: ListingUpdateSync) {
        const confirmation = sync?.confirmation?.channel === 'ALLEGRO' ? sync.confirmation : undefined;
        if (sync && confirmation?.operationId) {
            const result = await this.getListingPublication(context, externalId, confirmation.operationId);
            if (result.error) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, result.error);
            if (result.operationId) return sync.waitForConfirmation({ ...confirmation, operationId: result.operationId }, result.retryAfterMs);
        }
        return this.editOffer(context, externalId, async (baseUrl, token, offer) => {
            const content = confirmation?.content ?? (sync?.content && await prepareAllegroContent(token, sync.content));
            if (sync) {
                if (input.grossPrice !== undefined && offer.sellingMode?.price?.currency !== 'PLN') {
                    throw new AppError(ErrorNames.CONFLICT, 409, 'Oferta Allegro nie jest rozliczana w PLN.');
                }
                const matches = (content?.title === undefined || content.title === offer.name)
                    && (!content?.images || isDeepStrictEqual(content.images, offer.images))
                    && (!content?.description || isDeepStrictEqual(content.description, offer.description?.sections))
                    && (!input.allegro?.categoryId || offer.category.id === input.allegro.categoryId)
                    && (input.grossPrice === undefined || Number(offer.sellingMode?.price?.amount) === Number(input.grossPrice))
                    && (input.allegro?.parameters ?? []).every(({ id, productIndex, value }) => {
                        const fields = productIndex === undefined ? offer.parameters : offer.productSet?.[productIndex]?.product.parameters;
                        const actual = fields?.find((field) => field.id === id);
                        if (!value) return !actual || (!actual.values?.length && !actual.valuesIds?.length && !actual.rangeValue);
                        if (!actual) return false;
                        if (value.rangeValue) return actual.rangeValue?.from === value.rangeValue.from && actual.rangeValue.to === value.rangeValue.to;
                        const expected = value.valuesIds ?? value.values;
                        const saved = value.valuesIds ? actual.valuesIds : actual.values;
                        return Boolean(expected && saved && JSON.stringify([...expected].sort()) === JSON.stringify([...saved].sort()));
                    });
                if (matches) {
                    const category = await AllegroOffersApiClient.getCategory(baseUrl, token, offer.category.id);
                    return mapAllegroOfferDetails(offer, category.name);
                }
                if (sync.confirmation) {
                    const errors = offer.validation?.errors?.map(({ userMessage, code }) => userMessage || code).join('\n');
                    if (errors) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, errors);
                    return sync.waitForConfirmation({ channel: 'ALLEGRO', content }, 3_000);
                }
            }
            const patch = await buildAllegroOfferPatch(baseUrl, token, offer, content?.title ? { ...input, title: content.title } : input);
            if (content?.images) patch.images = content.images;
            if (content?.description) patch.description = { sections: content.description };
            if (!Object.keys(patch).length) return;
            const pending = await AllegroOffersApiClient.updateOffer(baseUrl, token, externalId, patch, Boolean(sync));
            if (sync) return sync.waitForConfirmation({ channel: 'ALLEGRO', content, operationId: pending?.operationId }, pending?.retryAfterMs ?? 1_000);
        });
    }

    async updateListingImage(context: MarketplaceConnectionContext, externalId: string, change: { file: UploadedFile } | { imageId: string }) {
        return this.editOffer(context, externalId, async (baseUrl, token, offer) => {
            const gallery = mapAllegroListingImages(offer);
            let images = gallery.images.map(({ url }) => url);
            if ('file' in change) {
                if (images.length >= 16) {
                    throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Galeria Allegro może zawierać do 16 zdjęć.');
                }
                const url = await AllegroOffersApiClient.uploadImage(token, change.file);
                if (images.includes(url)) return gallery;
                images.push(url);
            } else {
                const target = gallery.images.find(({ id }) => id === change.imageId);
                if (!target) return gallery;
                if (offer.description?.sections.some(({ items }) => items.some((item) => item.type === 'IMAGE' && item.url === target.url))) {
                    throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Najpierw usuń to zdjęcie z opisu i zapisz opis oferty.');
                }
                images = images.filter((url) => url !== target.url);
            }
            await AllegroOffersApiClient.updateOffer(baseUrl, token, externalId, { images });
            return mapAllegroListingImages(await AllegroOffersApiClient.getOffer(baseUrl, token, externalId));
        });
    }

    private async editOffer<T>(
        context: MarketplaceConnectionContext, externalId: string,
        edit: (baseUrl: string, token: string, offer: Awaited<ReturnType<typeof AllegroOffersApiClient.getOffer>>) => Promise<T>,
    ) {
        if (AllegroOffersAdapter.editingOffers.has(externalId)) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Ta oferta jest już aktualizowana. Poczekaj na zakończenie zapisu.');
        }
        AllegroOffersAdapter.editingOffers.add(externalId);
        try {
            return await AllegroAccessTokenProvider.withAccessToken(requireAllegroIntegrationId(context.integrationId), async (baseUrl, token) =>
                edit(baseUrl, token, await AllegroOffersApiClient.getOffer(baseUrl, token, externalId)));
        } finally {
            AllegroOffersAdapter.editingOffers.delete(externalId);
        }
    }

    async getListings(context: MarketplaceConnectionContext, options: MarketplaceListingsPageOptions = {}): Promise<MarketplaceListingsPage> {
        const integrationId = requireAllegroIntegrationId(context.integrationId);
        const query = AllegroOffersQuerySchema.parse(options);
        const page = await AllegroAccessTokenProvider.withAccessToken(integrationId, (baseUrl, accessToken) =>
            AllegroOffersApiClient.getOffers(baseUrl, accessToken, query),
        );
        const nextOffset = query.offset + page.count;

        return {
            listings: page.offers.map((offer) => ({
                externalId: offer.id,
                externalReference: offer.external?.id ?? null,
                externalUrl: allegroOfferUrl(offer.id, offer.publication.status),
                publicationStatus: offer.publication.status,
            })),
            totalCount: page.totalCount,
            nextOffset: page.count > 0 && nextOffset < page.totalCount ? nextOffset : null,
        };
    }
}
