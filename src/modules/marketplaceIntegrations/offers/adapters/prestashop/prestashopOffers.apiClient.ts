import type { ZodType, ZodTypeDef } from 'zod';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { requestPrestashop } from '../../../providers/prestashop/prestashop.request';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';
import {
    PrestashopOfferCategorySchema, PrestashopOfferDetailsSchema, PrestashopOfferPublicationSchema, PrestashopOffersQuerySchema,
    PrestashopOffersSchema, PrestashopOfferStockSchema, PrestashopProductFeaturesSchema, PrestashopProductFeatureValuesSchema,
} from './prestashopOffers.schema';

const resourceNotFound = 'Nie znaleziono żądanego zasobu w PrestaShop.';

export class PrestashopOffersApiClient {
    static updateOfferActive(baseUrl: string, apiKey: string, shopId: string, externalId: string, active: boolean) {
        const path = this.productResource(externalId);
        return requestPrestashop(baseUrl, apiKey, path, null, {
            shopId,
            xml: `<prestashop><product><id>${externalId}</id><active>${active ? '1' : '0'}</active></product></prestashop>`,
            notFoundMessage: 'Nie znaleziono produktu w PrestaShop.',
        });
    }

    static getOfferPublication(baseUrl: string, apiKey: string, shopId: string, externalId: string) {
        return this.readProduct(baseUrl, apiKey, shopId, externalId, PrestashopOfferPublicationSchema);
    }

    static getOffer(baseUrl: string, apiKey: string, shopId: string, externalId: string) {
        return this.readProduct(baseUrl, apiKey, shopId, externalId, PrestashopOfferDetailsSchema, {
            'price[price_tax_incl][use_tax]': '1',
            'price[price_tax_incl][use_reduction]': '1',
            'price[price_tax_incl][quantity]': '1',
            'price[price_tax_incl][product_attribute]': '0',
            'price[price_tax_incl][decimals]': '2',
        });
    }

    static getCategory(baseUrl: string, apiKey: string, shopId: string, categoryId: string) {
        return requestPrestashop(baseUrl, apiKey, `categories/${encodeURIComponent(categoryId)}`, PrestashopOfferCategorySchema, {
            shopId, notFoundMessage: resourceNotFound,
        });
    }

    static getStock(baseUrl: string, apiKey: string, shopId: string, stockId: string) {
        return requestPrestashop(baseUrl, apiKey, `stock_availables/${encodeURIComponent(stockId)}`, PrestashopOfferStockSchema, {
            shopId, notFoundMessage: resourceNotFound,
        });
    }

    static getFeatures(baseUrl: string, apiKey: string, shopId: string, ids: string[]) {
        return requestPrestashop(baseUrl, apiKey, 'product_features', PrestashopProductFeaturesSchema, {
            shopId, notFoundMessage: resourceNotFound,
            query: { display: 'full', 'filter[id]': `[${[...new Set(ids)].join('|')}]` },
        });
    }

    static getFeatureValues(baseUrl: string, apiKey: string, shopId: string, ids: string[]) {
        return requestPrestashop(baseUrl, apiKey, 'product_feature_values', PrestashopProductFeatureValuesSchema, {
            shopId, notFoundMessage: resourceNotFound,
            query: { display: 'full', 'filter[id]': `[${[...new Set(ids)].join('|')}]` },
        });
    }

    static async getOffers(baseUrl: string, apiKey: string, shopId: string, options: MarketplaceListingsPageOptions = {}) {
        const { limit, offset } = PrestashopOffersQuerySchema.parse(options);
        return requestPrestashop(baseUrl, apiKey, 'products', PrestashopOffersSchema, {
            shopId,
            query: { display: '[id,reference,active,state]', sort: '[id_ASC]', limit: `${offset},${limit}` },
        });
    }

    private static productResource(externalId: string) {
        if (!/^[1-9]\d*$/.test(externalId)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nieprawidłowy identyfikator produktu PrestaShop.');
        }
        return `products/${externalId}`;
    }

    private static async readProduct<T extends { product: { id: string } }>(
        baseUrl: string, apiKey: string, shopId: string, externalId: string,
        schema: ZodType<T, ZodTypeDef, unknown>, query?: Record<string, string>,
    ): Promise<T['product']> {
        const { product } = await requestPrestashop(baseUrl, apiKey, this.productResource(externalId), schema, {
            shopId, query, notFoundMessage: resourceNotFound,
        });
        if (product.id !== externalId) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'PrestaShop zwrócił inny produkt niż żądany.');
        }
        return product;
    }
}
