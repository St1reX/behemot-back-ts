import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import type { MarketplaceOffersAdapter, MarketplaceListingsPage, MarketplaceListingsPageOptions } from '../../types/offers.types';
import { AllegroOffersApiClient } from './allegroOffers.apiClient';
import { AllegroOffersQuerySchema } from './allegroOffers.schema';
import { AllegroAccessTokenProvider } from '../../../providers/allegro/oAuth/allegroAccessToken.provider';

export class AllegroOffersAdapter implements MarketplaceOffersAdapter {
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
