import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { requestEmag } from '../../../providers/emag/emag.request';
import { EmagResponseSchema } from '../../../providers/emag/emag.response';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';
import {
    EmagOfferCategorySchema, EmagOfferDetailsSchema, EmagOfferIdSchema,
    EmagOffersQuerySchema, EmagOffersSchema, EmagVatRatesSchema,
} from './emagOffers.schema';

export class EmagOffersApiClient {
    static async updateOfferStatus(baseUrl: string, username: string, password: string, externalId: string, status: 0 | 1) {
        const id = EmagOfferIdSchema.parse(externalId);
        await requestEmag(baseUrl, username, password, 'offer/save', { data: [{ id, status }] }, EmagResponseSchema);
    }

    static async getOffer(baseUrl: string, username: string, password: string, externalId: string) {
        const id = EmagOfferIdSchema.parse(externalId);
        // Read filters belong at the top level of the request body.
        const { results } = await requestEmag(baseUrl, username, password, 'product_offer/read',
            { id, currentPage: 1, itemsPerPage: 2 }, EmagOfferDetailsSchema, { retryRead: true });
        if (results.length === 0) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono oferty w eMAG.');
        }
        if (results.length !== 1 || results[0].id !== externalId) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'eMAG zwrócił inne oferty niż żądana.');
        }
        return results[0];
    }

    static getCategory(baseUrl: string, username: string, password: string, categoryId: string) {
        return requestEmag(baseUrl, username, password, 'category/read?language=PL',
            { id: Number(categoryId), currentPage: 1, itemsPerPage: 1, valuesPerPage: 1 }, EmagOfferCategorySchema, { retryRead: true });
    }

    static async getOffers(baseUrl: string, username: string, password: string, options: MarketplaceListingsPageOptions = {}) {
        const { limit, offset } = EmagOffersQuerySchema.parse(options);
        return requestEmag(baseUrl, username, password, 'product_offer/read',
            { currentPage: offset / limit + 1, itemsPerPage: limit }, EmagOffersSchema, { retryRead: true });
    }

    static getVatRates(baseUrl: string, username: string, password: string) {
        return requestEmag(baseUrl, username, password, 'vat/read', {}, EmagVatRatesSchema, { retryRead: true });
    }
}
