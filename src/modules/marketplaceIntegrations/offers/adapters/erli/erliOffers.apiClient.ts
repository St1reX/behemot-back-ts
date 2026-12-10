import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { requestErli } from '../../../providers/erli/erli.request';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';
import { ErliAttributeDictionariesSchema, ErliCategoryAttributesSchema, ErliOfferDetailsSchema, ErliOffersSchema, type ErliExternalAttribute } from './erliOffers.schema';
import type { buildErliOfferPatch } from './editing/erliOfferUpdate';

export class ErliOffersApiClient {
    static updateOffer(baseUrl: string, token: string, externalId: string, body: (ReturnType<typeof buildErliOfferPatch> & { externalAttributes?: ErliExternalAttribute[] }) | { status: 'active' | 'inactive' }) {
        return requestErli(baseUrl, token, `products/${encodeURIComponent(externalId)}`, null, {
            method: 'PATCH',
            body,
            debugCategoryParameters: 'externalAttributes' in body && body.externalAttributes !== undefined,
        });
    }

    static async getCategoryAttributes(baseUrl: string, token: string, categoryId: number) {
        const options = { method: 'POST' as const, body: { categoryId }, debugCategoryParameters: true };
        const [attributes, dictionaries] = await Promise.all([
            requestErli(baseUrl, token, 'dictionaries/attributes/_search', ErliCategoryAttributesSchema, options),
            requestErli(baseUrl, token, 'dictionaries/attributeValues/_search', ErliAttributeDictionariesSchema, options),
        ]);
        return { attributes, dictionaries };
    }

    static async getOffer(baseUrl: string, token: string, externalId: string, debugCategoryParameters = false) {
        const offer = await requestErli(baseUrl, token, `products/${encodeURIComponent(externalId)}`, ErliOfferDetailsSchema, { debugCategoryParameters });
        if (offer.externalId !== externalId) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'ERLI zwróciło inną ofertę niż żądana.');
        }
        return offer;
    }

    static getOffers(baseUrl: string, token: string, { limit, offset }: Required<MarketplaceListingsPageOptions>) {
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
