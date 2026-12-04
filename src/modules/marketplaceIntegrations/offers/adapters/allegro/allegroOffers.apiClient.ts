import { throwAllegroError } from '../../../providers/allegro/allegro.errors';
import { parseAllegroResponse } from '../../../providers/allegro/allegro.response';
import { AllegroOffersQuerySchema, AllegroOffersSchema } from './allegroOffers.schema';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';

export class AllegroOffersApiClient {
    static async getOffers(baseUrl: string, accessToken: string, options: MarketplaceListingsPageOptions = {}) {
        const { limit, offset } = AllegroOffersQuerySchema.parse(options);
        const url = new URL('sale/offers', baseUrl);
        url.search = new URLSearchParams({ limit: String(limit), offset: String(offset) }).toString();

        try {
            const response = await fetch(url, {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/vnd.allegro.public.v1+json',
                    'User-Agent': 'Behemot/1.0',
                },
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            return await parseAllegroResponse(response, AllegroOffersSchema);
        } catch (error) {
            throwAllegroError(error);
        }
    }
}
