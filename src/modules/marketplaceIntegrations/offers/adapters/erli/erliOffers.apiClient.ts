import { throwErliError } from '../../../providers/erli/erli.errors';
import { parseErliResponse } from '../../../providers/erli/erli.response';
import { ErliOffersQuerySchema, ErliOffersSchema } from './erliOffers.schema';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';

export class ErliOffersApiClient {
    static async getOffers(baseUrl: string, token: string, options: MarketplaceListingsPageOptions = {}) {
        const { limit, offset } = ErliOffersQuerySchema.parse(options);

        try {
            const response = await fetch(new URL('products/_search', baseUrl), {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'User-Agent': 'Behemot/1.0',
                },
                body: JSON.stringify({
                    pagination: {
                        sortField: 'marketplaceId',
                        order: 'ASC',
                        limit,
                        ...(offset > 0 ? { after: offset } : {}),
                    },
                    fields: ['externalId', 'marketplaceId', 'sku', 'slug', 'status', 'archived'],
                }),
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            return await parseErliResponse(response, ErliOffersSchema);
        } catch (error) {
            throwErliError(error);
        }
    }
}
