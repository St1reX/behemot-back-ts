import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import type { MarketplaceOffersAdapter, MarketplaceListingsPage, MarketplaceListingsPageOptions } from '../../types/offers.types';
import { AllegroOffersApiClient } from './allegroOffers.apiClient';
import { AllegroOffersQuerySchema, AllegroPublicationOperationIdSchema } from './allegroOffers.schema';
import { AllegroAccessTokenProvider } from '../../../providers/allegro/oAuth/allegroAccessToken.provider';
import { mapAllegroOfferDetails } from './allegroOfferDetails.mapper';

export class AllegroOffersAdapter implements MarketplaceOffersAdapter {
    async setListingPublication(context: MarketplaceConnectionContext, externalId: string, status: 'ACTIVE' | 'ENDED') {
        return AllegroAccessTokenProvider.withAccessToken(this.ensureIntegrationId(context.integrationId), (baseUrl, accessToken) =>
            AllegroOffersApiClient.publicationRequest(baseUrl, accessToken, externalId, { status }),
        );
    }

    async getListingPublication(context: MarketplaceConnectionContext, externalId: string, operationId?: string) {
        const allegroOperationId = operationId === undefined ? undefined : AllegroPublicationOperationIdSchema.parse(operationId);
        return AllegroAccessTokenProvider.withAccessToken(this.ensureIntegrationId(context.integrationId), (baseUrl, accessToken) =>
            AllegroOffersApiClient.publicationRequest(baseUrl, accessToken, externalId, { operationId: allegroOperationId }),
        );
    }

    async getListingDetails(context: MarketplaceConnectionContext, externalId: string) {
        const integrationId = this.ensureIntegrationId(context.integrationId);
        return AllegroAccessTokenProvider.withAccessToken(integrationId, async (baseUrl, accessToken) => {
            const offer = await AllegroOffersApiClient.getOffer(baseUrl, accessToken, externalId);
            if (offer.id !== externalId) {
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Allegro zwróciło inną ofertę niż żądana.');
            }
            const category = await AllegroOffersApiClient.getCategory(baseUrl, accessToken, offer.category.id);
            return mapAllegroOfferDetails(offer, category.name);
        });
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
