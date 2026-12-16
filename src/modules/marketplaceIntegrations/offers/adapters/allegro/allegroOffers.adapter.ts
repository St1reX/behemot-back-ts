import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { UploadedFile } from '../../../../../types/upload.types';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import type { MarketplaceOffersAdapter, MarketplaceListingsPage, MarketplaceListingsPageOptions } from '../../types/offers.types';
import { AllegroOffersApiClient } from './allegroOffers.apiClient';
import { AllegroOffersQuerySchema, AllegroPublicationOperationIdSchema } from './allegroOffers.schema';
import { AllegroAccessTokenProvider } from '../../../providers/allegro/oAuth/allegroAccessToken.provider';
import { mapAllegroListingImages, mapAllegroOfferDetails, mapAllegroOfferPreview } from './allegroOffers.mapper';
import type { MarketplaceListingUpdate } from '../../types/offers.request.types';
import { loadAllegroEditorOptions } from './editing/allegroOfferEditOptions';
import { buildAllegroOfferPatch } from './editing/allegroOfferUpdate';
import { mapAllegroEditorParameters } from './editing/allegroOfferParameters';

export class AllegroOffersAdapter implements MarketplaceOffersAdapter {
    private static readonly editingOffers = new Set<string>();

    getListingCreationCategories(context: MarketplaceConnectionContext, { parentId }: { parentId?: string }) {
        return AllegroAccessTokenProvider.withAccessToken(this.ensureIntegrationId(context.integrationId), async (baseUrl, token) => {
            const { categories } = await AllegroOffersApiClient.listCategories(baseUrl, token, parentId);
            return { categories, nextCursor: null };
        });
    }

    getListingCreationCategoryBranches(context: MarketplaceConnectionContext, parentIds: (string | undefined)[]) {
        return AllegroAccessTokenProvider.withAccessToken(this.ensureIntegrationId(context.integrationId), (baseUrl, token) =>
            Promise.all(parentIds.map(async (parentId) => {
                const { categories } = await AllegroOffersApiClient.listCategories(baseUrl, token, parentId);
                return { categories, nextCursor: null };
            })));
    }

    getListingCreationParameters(context: MarketplaceConnectionContext, categoryId: string) {
        return AllegroAccessTokenProvider.withAccessToken(this.ensureIntegrationId(context.integrationId), async (baseUrl, token) => {
            const { parameters: definitions } = await AllegroOffersApiClient.getCategoryParameters(baseUrl, token, categoryId);
            const productIds = new Set(definitions.filter(({ options }) => options.describesProduct).map(({ id }) => id));
            const parameters = mapAllegroEditorParameters(definitions, []).map(({ value: _value, displayValue: _displayValue, ...field }) => ({
                ...field, scope: productIds.has(field.id) ? 'product' as const : 'offer' as const,
            }));
            return { parameters, warnings: [] };
        });
    }

    getListingShippingRates(context: MarketplaceConnectionContext) {
        return AllegroAccessTokenProvider.withAccessToken(this.ensureIntegrationId(context.integrationId), AllegroOffersApiClient.listShippingRates);
    }
    async setListingPublication(context: MarketplaceConnectionContext, externalId: string, status: 'ACTIVE' | 'ENDED') {
        return AllegroAccessTokenProvider.withAccessToken(this.ensureIntegrationId(context.integrationId), (baseUrl, accessToken) =>
            AllegroOffersApiClient.setOfferPublication(baseUrl, accessToken, externalId, status),
        );
    }

    async getListingPublication(context: MarketplaceConnectionContext, externalId: string, operationId?: string) {
        const allegroOperationId = operationId === undefined ? undefined : AllegroPublicationOperationIdSchema.parse(operationId);
        return AllegroAccessTokenProvider.withAccessToken(this.ensureIntegrationId(context.integrationId), (baseUrl, accessToken) =>
            allegroOperationId === undefined
                ? AllegroOffersApiClient.getOfferPublication(baseUrl, accessToken, externalId)
                : AllegroOffersApiClient.getPublicationOperation(baseUrl, accessToken, externalId, allegroOperationId),
        );
    }

    async getListingPreview(context: MarketplaceConnectionContext, externalId: string) {
        return AllegroAccessTokenProvider.withAccessToken(this.ensureIntegrationId(context.integrationId), async (baseUrl, token) =>
            mapAllegroOfferPreview(await AllegroOffersApiClient.getOffer(baseUrl, token, externalId)),
        );
    }

    async getListingDetails(context: MarketplaceConnectionContext, externalId: string) {
        const integrationId = this.ensureIntegrationId(context.integrationId);
        return AllegroAccessTokenProvider.withAccessToken(integrationId, async (baseUrl, accessToken) => {
            const offer = await AllegroOffersApiClient.getOffer(baseUrl, accessToken, externalId);
            const category = await AllegroOffersApiClient.getCategory(baseUrl, accessToken, offer.category.id);
            return mapAllegroOfferDetails(offer, category.name);
        });
    }

    async getListingEditOptions(context: MarketplaceConnectionContext, externalId: string) {
        return AllegroAccessTokenProvider.withAccessToken(this.ensureIntegrationId(context.integrationId), async (baseUrl, token) => {
            const offer = await AllegroOffersApiClient.getOffer(baseUrl, token, externalId);
            return loadAllegroEditorOptions(baseUrl, token, offer);
        });
    }

    async updateListing(context: MarketplaceConnectionContext, externalId: string, input: MarketplaceListingUpdate) {
        await this.editOffer(context, externalId, async (baseUrl, token, offer) => {
            const patch = await buildAllegroOfferPatch(baseUrl, token, offer, input);
            if (!Object.keys(patch).length) return;
            await AllegroOffersApiClient.updateOffer(baseUrl, token, externalId, patch);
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
            return await AllegroAccessTokenProvider.withAccessToken(this.ensureIntegrationId(context.integrationId), async (baseUrl, token) =>
                edit(baseUrl, token, await AllegroOffersApiClient.getOffer(baseUrl, token, externalId)));
        } finally {
            AllegroOffersAdapter.editingOffers.delete(externalId);
        }
    }

    async getListings(context: MarketplaceConnectionContext, options: MarketplaceListingsPageOptions = {}): Promise<MarketplaceListingsPage> {
        const integrationId = this.ensureIntegrationId(context.integrationId);
        const query = AllegroOffersQuerySchema.parse(options);
        const page = await AllegroAccessTokenProvider.withAccessToken(integrationId, (baseUrl, accessToken) =>
            AllegroOffersApiClient.getOffers(baseUrl, accessToken, query),
        );
        const nextOffset = query.offset + page.count;

        return {
            listings: page.offers.map((offer) => ({
                externalId: offer.id,
                externalReference: offer.external?.id ?? null,
                externalUrl: offer.publication.status === 'ACTIVE' || offer.publication.status === 'ENDED'
                    ? `https://allegro.pl/oferta/${encodeURIComponent(offer.id)}`
                    : null,
                publicationStatus: offer.publication.status,
            })),
            totalCount: page.totalCount,
            nextOffset: page.count > 0 && nextOffset < page.totalCount ? nextOffset : null,
        };
    }

    private ensureIntegrationId(integrationId?: string) {
        if (!integrationId) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Brak identyfikatora integracji Allegro.');
        }
        return integrationId;
    }
}
