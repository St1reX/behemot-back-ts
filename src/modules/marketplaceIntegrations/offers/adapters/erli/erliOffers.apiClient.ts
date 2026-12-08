import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { requestErli } from '../../../providers/erli/erli.request';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';
import { ErliOfferDetailsSchema, ErliOffersQuerySchema, ErliOffersSchema } from './erliOffers.schema';

const notFoundMessage = 'Nie znaleziono oferty w ERLI.';

export class ErliOffersApiClient {
    static updateOfferStatus(baseUrl: string, token: string, externalId: string, status: 'active' | 'inactive') {
        return requestErli(baseUrl, token, `products/${encodeURIComponent(externalId)}`, null, {
            method: 'PATCH',
            body: { status },
            notFoundMessage,
        });
    }

    static async getOffer(baseUrl: string, token: string, externalId: string) {
        const offer = await requestErli(baseUrl, token, `products/${encodeURIComponent(externalId)}`, ErliOfferDetailsSchema, { notFoundMessage });
        if (offer.externalId !== externalId) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'ERLI zwróciło inną ofertę niż żądana.');
        }
        return offer;
    }

    static async getOffers(baseUrl: string, token: string, options: MarketplaceListingsPageOptions = {}) {
        const { limit, offset } = ErliOffersQuerySchema.parse(options);
        return requestErli(baseUrl, token, 'products/_search', ErliOffersSchema, {
            method: 'POST',
            body: {
                pagination: {
                    sortField: 'marketplaceId',
                    order: 'ASC',
                    limit,
                    ...(offset > 0 ? { after: offset } : {}),
                },
                fields: ['externalId', 'marketplaceId', 'sku', 'slug', 'status', 'archived'],
            },
        });
    }
}
