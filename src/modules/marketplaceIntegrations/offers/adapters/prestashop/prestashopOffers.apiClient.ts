import { throwPrestashopError } from '../../../providers/prestashop/prestashop.errors';
import { parsePrestashopResponse } from '../../../providers/prestashop/prestashop.response';
import { PrestashopOffersQuerySchema, PrestashopOffersSchema } from './prestashopOffers.schema';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { ZodType, ZodTypeDef } from 'zod';
import { PrestashopOfferDetailsSchema, PrestashopOfferCategorySchema, PrestashopOfferStockSchema, PrestashopProductFeaturesSchema, PrestashopProductFeatureValuesSchema } from './prestashopOffers.schema';

export class PrestashopOffersApiClient {
    static getOffer(baseUrl: string, apiKey: string, shopId: string, externalId: string) {
        return this.readDetailsResource(baseUrl, apiKey, shopId, `products/${encodeURIComponent(externalId)}`, PrestashopOfferDetailsSchema);
    }

    static getCategory(baseUrl: string, apiKey: string, shopId: string, categoryId: string) {
        return this.readDetailsResource(baseUrl, apiKey, shopId, `categories/${encodeURIComponent(categoryId)}`, PrestashopOfferCategorySchema);
    }

    static getStock(baseUrl: string, apiKey: string, shopId: string, stockId: string) {
        return this.readDetailsResource(baseUrl, apiKey, shopId, `stock_availables/${encodeURIComponent(stockId)}`, PrestashopOfferStockSchema);
    }

    static getFeatures(baseUrl: string, apiKey: string, shopId: string, ids: string[]) {
        return this.readDetailsResource(baseUrl, apiKey, shopId, 'product_features', PrestashopProductFeaturesSchema, ids);
    }

    static getFeatureValues(baseUrl: string, apiKey: string, shopId: string, ids: string[]) {
        return this.readDetailsResource(baseUrl, apiKey, shopId, 'product_feature_values', PrestashopProductFeatureValuesSchema, ids);
    }

    private static async readDetailsResource<T>(baseUrl: string, apiKey: string, shopId: string, resource: string, schema: ZodType<T, ZodTypeDef, unknown>, ids?: string[]) {
        const url = new URL(resource, baseUrl);
        url.search = new URLSearchParams({ output_format: 'JSON', id_shop: shopId,
            ...(ids ? { display: 'full', 'filter[id]': `[${[...new Set(ids)].join('|')}]` } : {}),
        }).toString();
        try {
            const response = await fetch(url, {
                method: 'GET',
                headers: {
                    Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}`,
                    Accept: 'application/json',
                    'User-Agent': 'Behemot/1.0',
                },
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            if (response.status === 404) {
                await response.body?.cancel();
                throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono żądanego zasobu w PrestaShop.');
            }
            return await parsePrestashopResponse(response, schema);
        } catch (error) {
            throwPrestashopError(error);
        }
    }

    static async getOffers(baseUrl: string, apiKey: string, shopId: string, options: MarketplaceListingsPageOptions = {}) {
        const { limit, offset } = PrestashopOffersQuerySchema.parse(options);
        const url = new URL('products', baseUrl);
        url.search = new URLSearchParams({
            display: '[id,reference,active,state]',
            output_format: 'JSON',
            sort: '[id_ASC]',
            limit: `${offset},${limit}`,
            id_shop: shopId,
        }).toString();

        try {
            const response = await fetch(url, {
                method: 'GET',
                headers: {
                    Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}`,
                    Accept: 'application/json',
                    'User-Agent': 'Behemot/1.0',
                },
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            return await parsePrestashopResponse(response, PrestashopOffersSchema);
        } catch (error) {
            throwPrestashopError(error);
        }
    }
}
