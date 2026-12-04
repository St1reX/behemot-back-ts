import { throwAllegroError } from './allegro.errors';
import { parseAllegroResponse } from './allegro.response';
import { AllegroOffersQuerySchema, AllegroOffersSchema, AllegroUserSchema } from './allegro.schema';
import type { MarketplaceListingsPageOptions } from '../../types/marketplaceAdapter.types';

export class AllegroApiClient {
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

    static async getUser(baseUrl: string, accessToken: string) {
        try {
            const response = await fetch(new URL('me', baseUrl), {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/vnd.allegro.public.v1+json',
                    'User-Agent': 'Behemot/1.0',
                },
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            return await parseAllegroResponse(response, AllegroUserSchema);
        } catch (error) {
            throwAllegroError(error);
        }
    }
}
