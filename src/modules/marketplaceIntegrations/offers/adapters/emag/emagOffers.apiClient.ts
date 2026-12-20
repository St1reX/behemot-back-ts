import { createHash } from 'node:crypto';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { requestEmag } from '../../../providers/emag/emag.request';
import { EmagResponseSchema } from '../../../providers/emag/emag.response';
import { getEmagVatRates } from '../../../providers/emag/emag.vat';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';
import {
    EmagListingCategoriesSchema, EmagOfferCategorySchema, EmagOfferDetailsSchema, EmagOfferIdSchema,
    EmagOffersSchema, type EmagOfferCategory, type EmagOfferPatch, type EmagProductSave,
} from './emagOffers.schema';

export const emagCategoryValuesPerPage = 100;

export class EmagOffersApiClient {
    private static readonly listingCategoryPages = new Map<string, {
        expiresAt: number;
        category: Promise<EmagOfferCategory | null>;
    }>();

    static createDraft(baseUrl: string, username: string, password: string, body: EmagProductSave & {
        id: number; category_id: number; brand: string; part_number: string; ean?: string[]; min_sale_price: number; max_sale_price: number;
    }) {
        return requestEmag(baseUrl, username, password, 'product_offer/save', { data: [body] }, EmagResponseSchema,
            { includeErrorMessages: true });
    }

    static async updateOffer(baseUrl: string, username: string, password: string, externalId: string, patch: EmagOfferPatch) {
        const id = EmagOfferIdSchema.parse(externalId);
        await requestEmag(baseUrl, username, password, 'offer/save', { data: [{ id, ...patch }] }, EmagResponseSchema);
    }

    static async updateProduct(baseUrl: string, username: string, password: string, externalId: string, product: EmagProductSave | { status: 2 } | (EmagOfferPatch & {
        sale_price: number; min_sale_price: number; max_sale_price: number;
    })) {
        const id = EmagOfferIdSchema.parse(externalId);
        await requestEmag(baseUrl, username, password, 'product_offer/save',
            { data: [{ id, ...product }] }, EmagResponseSchema, { includeErrorMessages: true });
    }

    static async getOffer(baseUrl: string, username: string, password: string, externalId: string, signal?: AbortSignal) {
        const id = EmagOfferIdSchema.parse(externalId);
        // Read filters belong at the top level of the request body.
        const { results } = await requestEmag(baseUrl, username, password, 'product_offer/read',
            { id, currentPage: 1, itemsPerPage: 2 }, EmagOfferDetailsSchema, { retryRead: true, signal });
        if (results.length === 0) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono oferty w eMAG.');
        }
        if (results.length !== 1 || results[0].id !== externalId) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'eMAG zwrócił inne oferty niż żądana.');
        }
        return results[0];
    }

    static getCategory(baseUrl: string, username: string, password: string, categoryId: string, valuesCurrentPage = 1, valuesPerPage = 1, signal?: AbortSignal) {
        // Category parameters are submitted using the market's original dictionary values.
        return requestEmag(baseUrl, username, password, 'category/read',
            { id: Number(categoryId), currentPage: 1, itemsPerPage: 1, valuesCurrentPage, valuesPerPage }, EmagOfferCategorySchema,
            { retryRead: true, retryRateLimit: true, signal });
    }

    static listCategories(baseUrl: string, username: string, password: string, page: number, pageSize: number) {
        return requestEmag(baseUrl, username, password, 'category/read?language=PL',
            { currentPage: page, itemsPerPage: pageSize }, EmagListingCategoriesSchema, {
                retryRead: true, signal: AbortSignal.timeout(12_000),
            });
    }

    static getListingCategoryPage(baseUrl: string, username: string, password: string, categoryId: string, page: number) {
        const key = createHash('sha256').update(JSON.stringify([baseUrl, username, password, categoryId, page])).digest('hex');
        const now = Date.now();
        const cached = this.listingCategoryPages.get(key);
        if (cached && cached.expiresAt > now) return cached.category;

        const category = this.getCategory(baseUrl, username, password, categoryId, page, emagCategoryValuesPerPage, AbortSignal.timeout(12_000))
            .then(({ results }) => results.find(({ id }) => id === categoryId) ?? null)
            .then((result) => {
                if (!result && this.listingCategoryPages.get(key)?.category === category) this.listingCategoryPages.delete(key);
                return result;
            }, (error: unknown) => {
                if (this.listingCategoryPages.get(key)?.category === category) this.listingCategoryPages.delete(key);
                throw error;
            });
        this.listingCategoryPages.delete(key);
        this.listingCategoryPages.set(key, { expiresAt: now + 15 * 60_000, category });
        if (this.listingCategoryPages.size > 256) {
            const oldest = this.listingCategoryPages.keys().next().value;
            if (oldest !== undefined) this.listingCategoryPages.delete(oldest);
        }
        return category;
    }

    static async getCategoryForEditing(
        baseUrl: string, username: string, password: string, categoryId: string,
        { parameterIds, includeOptional }: { parameterIds?: ReadonlySet<string>; includeOptional?: boolean } = {},
    ) {
        const signal = AbortSignal.timeout(90_000);
        const valuesPerPage = emagCategoryValuesPerPage;
        const firstPage = await this.getCategory(baseUrl, username, password, categoryId, 1, valuesPerPage, signal);
        const category = firstPage.results.find(({ id }) => id === categoryId);
        if (!category?.characteristics) return { category: category ?? null, incomplete: false };

        const selectedFields = category.characteristics.filter(({ id, is_mandatory }) =>
            parameterIds ? parameterIds.has(id) : is_mandatory === true);
        const dictionaryFields = selectedFields.filter(({ allow_new_value }) => allow_new_value !== true);
        const dictionaries = new Map(dictionaryFields.map(({ id, values }) => [id, new Set(values ?? [])]));
        let nextPageNeeded = dictionaryFields.some(({ values }) => (values?.length ?? 0) >= valuesPerPage);
        for (let page = 2; nextPageNeeded && !signal.aborted; page++) {
            const response = await this.getCategory(baseUrl, username, password, categoryId, page, valuesPerPage, signal)
                .catch((error: unknown) => {
                    if (signal.aborted || (error instanceof AppError && error.statusCode === 429)) return null;
                    throw error;
                });
            if (!response) break;
            const characteristics = response.results.find(({ id }) => id === categoryId)?.characteristics ?? [];
            nextPageNeeded = false;
            let addedValuesOnFullPage = false;
            for (const { id, values } of characteristics) {
                const dictionary = dictionaries.get(id);
                if (!dictionary || !values?.length) continue;
                const previousSize = dictionary.size;
                values.forEach((value) => dictionary.add(value));
                if (values.length >= valuesPerPage) {
                    nextPageNeeded = true;
                    if (dictionary.size > previousSize) addedValuesOnFullPage = true;
                }
            }
            if (nextPageNeeded && !addedValuesOnFullPage) break;
        }
        return {
            category: {
                ...category,
                characteristics: (includeOptional ? category.characteristics : selectedFields).map((field) => {
                    const dictionary = dictionaries.get(field.id);
                    return dictionary ? { ...field, values: [...dictionary] } : field;
                }),
            },
            incomplete: nextPageNeeded,
        };
    }

    static getOffers(baseUrl: string, username: string, password: string, { limit, offset }: Required<MarketplaceListingsPageOptions>) {
        return requestEmag(baseUrl, username, password, 'product_offer/read',
            { currentPage: offset / limit + 1, itemsPerPage: limit }, EmagOffersSchema, { retryRead: true });
    }

    static async getVatRate(baseUrl: string, username: string, password: string, vatId: string, signal?: AbortSignal) {
        const rates = await getEmagVatRates(baseUrl, username, password, signal);
        return rates.find((rate) => rate.vat_id === vatId)?.vat_rate ?? null;
    }
}
