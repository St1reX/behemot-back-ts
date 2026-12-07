import { throwAllegroError } from '../../../providers/allegro/allegro.errors';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { parseAllegroResponse } from '../../../providers/allegro/allegro.response';
import { AllegroOfferCategorySchema, AllegroOfferDetailsSchema, AllegroOffersQuerySchema, AllegroOffersSchema } from './allegroOffers.schema';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';

export class AllegroOffersApiClient {
    static async getOffer(baseUrl: string, accessToken: string, externalId: string) {
        try {
            const response = await fetch(new URL(`sale/product-offers/${encodeURIComponent(externalId)}`, baseUrl), {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/vnd.allegro.public.v1+json',
                    'Accept-Language': 'pl-PL',
                    'User-Agent': 'Behemot/1.0',
                },
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            if (response.status === 404) {
                await response.body?.cancel();
                throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono oferty w Allegro.');
            }
            return await parseAllegroResponse(response, AllegroOfferDetailsSchema);
        } catch (error) {
            throwAllegroError(error);
        }
    }

    static async getCategory(baseUrl: string, accessToken: string, categoryId: string) {
        try {
            const response = await fetch(new URL(`sale/categories/${encodeURIComponent(categoryId)}`, baseUrl), {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/vnd.allegro.public.v1+json',
                    'Accept-Language': 'pl-PL',
                    'User-Agent': 'Behemot/1.0',
                },
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            return await parseAllegroResponse(response, AllegroOfferCategorySchema);
        } catch (error) {
            throwAllegroError(error);
        }
    }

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
