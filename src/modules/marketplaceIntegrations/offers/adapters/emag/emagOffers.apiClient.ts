import { setTimeout as delay } from 'node:timers/promises';
import { throwEmagError } from '../../../providers/emag/emag.errors';
import { withEmagReadRetry } from '../../../providers/emag/emag.retry';
import { EmagResponseSchema, parseEmagResponse } from '../../../providers/emag/emag.response';
import { EmagOfferCategorySchema, EmagOfferDetailsSchema, EmagOfferIdSchema, EmagOffersQuerySchema, EmagOffersSchema, EmagVatRatesSchema } from './emagOffers.schema';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';

export class EmagOffersApiClient {
    static async updateOfferStatus(baseUrl: string, username: string, password: string, externalId: string, status: 0 | 1) {
        const id = EmagOfferIdSchema.parse(externalId);
        try {
            await delay(350);
            const response = await fetch(new URL('offer/save', baseUrl), {
                method: 'POST',
                headers: {
                    Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'User-Agent': 'Behemot/1.0',
                },
                body: JSON.stringify({ data: [{ id, status }] }),
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            await parseEmagResponse(response, EmagResponseSchema);
        } catch (error) {
            throwEmagError(error);
        }
    }

    static async getOffer(baseUrl: string, username: string, password: string, externalId: string) {
        const id = EmagOfferIdSchema.parse(externalId);
        return withEmagReadRetry(async () => {
            await delay(350);
            const response = await fetch(new URL('product_offer/read', baseUrl), {
                method: 'POST',
                headers: {
                    Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'User-Agent': 'Behemot/1.0',
                },
                // Filters must stay at the top level; a data wrapper makes eMAG ignore them.
                body: JSON.stringify({ id, currentPage: 1, itemsPerPage: 2 }),
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            return await parseEmagResponse(response, EmagOfferDetailsSchema);
        });
    }

    static async getCategory(baseUrl: string, username: string, password: string, categoryId: string) {
        return withEmagReadRetry(async () => {
            await delay(350);
            const response = await fetch(new URL('category/read?language=PL', baseUrl), {
                method: 'POST',
                headers: {
                    Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'User-Agent': 'Behemot/1.0',
                },
                body: JSON.stringify({ id: Number(categoryId), currentPage: 1, itemsPerPage: 1, valuesPerPage: 1 }),
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            return await parseEmagResponse(response, EmagOfferCategorySchema);
        });
    }

    static async getOffers(baseUrl: string, username: string, password: string, options: MarketplaceListingsPageOptions = {}) {
        const { limit, offset } = EmagOffersQuerySchema.parse(options);

        return withEmagReadRetry(async () => {
            // eMAG allows three requests per second across non-order resources.
            await delay(350);
            const response = await fetch(new URL('product_offer/read', baseUrl), {
                method: 'POST',
                headers: {
                    Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'User-Agent': 'Behemot/1.0',
                },
                body: JSON.stringify({ currentPage: offset / limit + 1, itemsPerPage: limit }),
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            return await parseEmagResponse(response, EmagOffersSchema);
        });
    }

    static async getVatRates(baseUrl: string, username: string, password: string) {
        return withEmagReadRetry(async () => {
            await delay(350);
            const response = await fetch(new URL('vat/read', baseUrl), {
                method: 'POST',
                headers: {
                    Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'User-Agent': 'Behemot/1.0',
                },
                body: JSON.stringify({}),
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            return await parseEmagResponse(response, EmagVatRatesSchema);
        });
    }

}
