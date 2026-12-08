import { throwErliError, throwErliResponseError } from '../../../providers/erli/erli.errors';
import { parseErliResponse } from '../../../providers/erli/erli.response';
import { ErliOfferDetailsSchema, ErliOffersQuerySchema, ErliOffersSchema } from './erliOffers.schema';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';

export class ErliOffersApiClient {
    static async updateOfferStatus(baseUrl: string, token: string, externalId: string, status: 'active' | 'inactive') {
        try {
            const response = await fetch(new URL(`products/${encodeURIComponent(externalId)}`, baseUrl), {
                method: 'PATCH',
                headers: {
                    Authorization: `Bearer ${token}`,
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'User-Agent': 'Behemot/1.0',
                },
                body: JSON.stringify({ status }),
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            await response.body?.cancel().catch(() => undefined);
            if (response.status === 404) {
                throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono oferty w ERLI.');
            }
            if (!response.ok) {
                throwErliResponseError(response.status);
            }
        } catch (error) {
            throwErliError(error);
        }
    }

    static async getOffer(baseUrl: string, token: string, externalId: string) {
        try {
            const response = await fetch(new URL(`products/${encodeURIComponent(externalId)}`, baseUrl), {
                method: 'GET',
                headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'Behemot/1.0' },
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            if (response.status === 404) {
                await response.body?.cancel();
                throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono oferty w ERLI.');
            }
            return await parseErliResponse(response, ErliOfferDetailsSchema);
        } catch (error) {
            throwErliError(error);
        }
    }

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
