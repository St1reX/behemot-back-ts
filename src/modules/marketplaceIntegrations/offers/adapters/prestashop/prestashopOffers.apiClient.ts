import { throwPrestashopError } from '../../../providers/prestashop/prestashop.errors';
import { parsePrestashopResponse } from '../../../providers/prestashop/prestashop.response';
import { PrestashopOffersQuerySchema, PrestashopOffersSchema } from './prestashopOffers.schema';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';

export class PrestashopOffersApiClient {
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
