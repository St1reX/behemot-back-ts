import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { requestErli } from '../../../providers/erli/erli.request';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';
import { ErliAttributeDictionariesSchema, ErliCategoryAttributesSchema, ErliListingCategoriesSchema, ErliListingShippingRatesSchema, ErliOfferDetailsSchema, ErliOffersSchema } from './erliOffers.schema';
import type { ErliOfferPatch } from './editing/erliOfferUpdate';

export class ErliOffersApiClient {
    static createDraft(baseUrl: string, token: string, externalId: string, body: object) {
        return requestErli(baseUrl, token, `products/${encodeURIComponent(externalId)}`, null, { method: 'POST', body });
    }

    static updateOffer(baseUrl: string, token: string, externalId: string, body: ErliOfferPatch | { status: 'active' | 'inactive' } | { archived: true }) {
        return requestErli(baseUrl, token, `products/${encodeURIComponent(externalId)}`, null, {
            method: 'PATCH',
            body,
        });
    }

    static async getCategoryAttributes(baseUrl: string, token: string, categoryId: number) {
        const options = { method: 'POST' as const, body: { categoryId } };
        const [attributes, dictionaries] = await Promise.all([
            requestErli(baseUrl, token, 'dictionaries/attributes/_search', ErliCategoryAttributesSchema, options),
            requestErli(baseUrl, token, 'dictionaries/attributeValues/_search', ErliAttributeDictionariesSchema, options),
        ]);
        return { attributes, dictionaries };
    }

    static listCategories(baseUrl: string, token: string, limit: number, cursor?: number) {
        return requestErli(baseUrl, token, 'dictionaries/category/_search', ErliListingCategoriesSchema, {
            method: 'POST', body: { limit, ...(cursor !== undefined && { after: cursor }) },
        });
    }

    static listShippingRates(baseUrl: string, token: string) {
        return requestErli(baseUrl, token, 'delivery/priceLists', ErliListingShippingRatesSchema);
    }

    static async getOffer(baseUrl: string, token: string, externalId: string, options?: { timeoutMs?: number }) {
        const offer = await requestErli(baseUrl, token, `products/${encodeURIComponent(externalId)}`, ErliOfferDetailsSchema, options);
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
