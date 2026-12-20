import { openAsBlob } from 'node:fs';
import { z } from 'zod';
import { setTimeout as delay } from 'node:timers/promises';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { UploadedFile } from '../../../../../types/upload.types';
import { readAllegroResponseError } from '../../../providers/allegro/allegro.errors';
import { requestAllegro } from '../../../providers/allegro/allegro.request';
import { parseAllegroResponse } from '../../../providers/allegro/allegro.response';
import type { MarketplaceListingsPageOptions, MarketplacePublicationResult } from '../../types/offers.types';
import { allegroOfferUrl } from './allegroOffers.mapper';
import {
    AllegroOfferCategorySchema, AllegroOfferDetailsSchema, AllegroOffersSchema,
    AllegroPublicationOperationIdSchema, AllegroPublicationSchema,
    AllegroCatalogProductSchema, AllegroCategoryParametersSchema, AllegroUploadedImageSchema,
} from './allegroOffers.schema';

function productOfferPath(externalId: string) {
    return `sale/product-offers/${encodeURIComponent(externalId)}`;
}

function offerOperationPath(externalId: string, operationId: string) {
    return `${productOfferPath(externalId)}/operations/${encodeURIComponent(operationId)}`;
}

export class AllegroOffersApiClient {
    static deleteDraft(baseUrl: string, accessToken: string, externalId: string) {
        return requestAllegro(baseUrl, accessToken, `sale/offers/${encodeURIComponent(externalId)}`, async (response) => {
            if (response.status === 204 || response.status === 404) return;
            throw await readAllegroResponseError(response);
        }, { method: 'DELETE', acceptLanguage: 'pl-PL' });
    }

    static createDraft(baseUrl: string, accessToken: string, body: object, onRejected: () => Promise<void>) {
        return requestAllegro(baseUrl, accessToken, 'sale/product-offers', async (response) => {
            if ([400, 401, 403, 404, 422, 429].includes(response.status)) await onRejected();
            if (response.status === 202) {
                const location = new URL(response.headers.get('location') ?? '', baseUrl);
                const id = location.pathname.match(/\/sale\/product-offers\/(\d+)\/operations\//)?.[1];
                if (!id) {
                    await response.body?.cancel().catch(() => undefined);
                    throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 503, 'Allegro nie zwróciło identyfikatora tworzonego szkicu.');
                }
                return { id, current: await this.readPublication(response, baseUrl, id) };
            }
            const offer = await parseAllegroResponse(response, AllegroPublicationSchema);
            return { id: offer.id, current: this.publicationResult(offer) };
        }, { post: body, acceptLanguage: 'pl-PL' });
    }

    static getOffersByReference(baseUrl: string, accessToken: string, reference: string) {
        return requestAllegro(baseUrl, accessToken, 'sale/offers', AllegroOffersSchema, {
            query: { 'external.id': reference, limit: '2' },
        });
    }

    static async uploadImageByUrl(accessToken: string, url: string) {
        const { location } = await requestAllegro('https://upload.allegro.pl', accessToken, 'sale/images', AllegroUploadedImageSchema,
            { post: { url }, acceptLanguage: 'pl-PL' });
        return location;
    }

    static setOfferPublication(baseUrl: string, accessToken: string, externalId: string, status: 'ACTIVE' | 'ENDED') {
        return requestAllegro(baseUrl, accessToken, productOfferPath(externalId),
            (response) => this.readPublication(response, baseUrl, externalId), {
                patch: { publication: { status } },
                redirect: 'manual',
                acceptLanguage: 'pl-PL',
            });
    }

    static getOfferPublication(baseUrl: string, accessToken: string, externalId: string) {
        return requestAllegro(baseUrl, accessToken, productOfferPath(externalId),
            (response) => this.readPublication(response, baseUrl, externalId), {
                redirect: 'manual',
                acceptLanguage: 'pl-PL',
            });
    }

    static getPublicationOperation(baseUrl: string, accessToken: string, externalId: string, operationId: string) {
        return requestAllegro(baseUrl, accessToken, offerOperationPath(externalId, operationId), async (response) => {
            if (response.status === 303) {
                await response.body?.cancel().catch(() => undefined);
                return this.getOfferPublication(baseUrl, accessToken, externalId);
            }
            if (response.status === 404 || response.status === 422) {
                const error = await readAllegroResponseError(response);
                const current = await this.getOfferPublication(baseUrl, accessToken, externalId);
                return { ...current, error: error.message };
            }
            return this.readPublication(response, baseUrl, externalId, operationId);
        }, { redirect: 'manual', acceptLanguage: 'pl-PL' });
    }

    static async getOffer(baseUrl: string, accessToken: string, externalId: string) {
        const offer = await requestAllegro(baseUrl, accessToken, productOfferPath(externalId), AllegroOfferDetailsSchema, {
            acceptLanguage: 'pl-PL',
        });
        this.ensureOfferMatches(offer.id, externalId);
        return offer;
    }

    static getCategory(baseUrl: string, accessToken: string, categoryId: string) {
        return requestAllegro(baseUrl, accessToken, `sale/categories/${encodeURIComponent(categoryId)}`, AllegroOfferCategorySchema, {
            acceptLanguage: 'pl-PL',
        });
    }

    static getCategoryParameters(baseUrl: string, accessToken: string, categoryId: string) {
        return requestAllegro(baseUrl, accessToken, `sale/categories/${encodeURIComponent(categoryId)}/parameters`,
            AllegroCategoryParametersSchema, { acceptLanguage: 'pl-PL' });
    }

    static listCategories(baseUrl: string, accessToken: string, parentId?: string) {
        return requestAllegro(baseUrl, accessToken, 'sale/categories', z.object({
            categories: z.array(z.object({ id: z.string(), name: z.string(), leaf: z.boolean() })),
        }), { query: parentId ? { 'parent.id': parentId } : undefined, acceptLanguage: 'pl-PL' });
    }

    static async listShippingRates(baseUrl: string, accessToken: string) {
        const { shippingRates } = await requestAllegro(baseUrl, accessToken, 'sale/shipping-rates', z.object({
            shippingRates: z.array(z.object({
                id: z.string(),
                name: z.string(),
                features: z.object({ managedByAllegro: z.boolean().optional(), isFulfillment: z.boolean().optional() }).nullish(),
            })),
        }), { acceptLanguage: 'pl-PL' });
        return shippingRates.filter(({ features }) => features?.managedByAllegro === false && features.isFulfillment !== true)
            .map(({ id, name }) => ({ id, name }));
    }

    static getCatalogProduct(baseUrl: string, accessToken: string, productId: string) {
        return requestAllegro(baseUrl, accessToken, `sale/products/${encodeURIComponent(productId)}`, AllegroCatalogProductSchema,
            { query: { language: 'pl-PL' }, acceptLanguage: 'pl-PL' });
    }

    static async uploadImage(accessToken: string, file: UploadedFile) {
        const upload = await openAsBlob(file.filePath, { type: file.mimeType });
        const { location } = await requestAllegro('https://upload.allegro.pl', accessToken, 'sale/images', AllegroUploadedImageSchema,
            { upload, acceptLanguage: 'pl-PL' });
        return location;
    }

    static async updateOffer(baseUrl: string, accessToken: string, externalId: string, patch: object, deferConfirmation = false) {
        let pending = await requestAllegro(baseUrl, accessToken, productOfferPath(externalId), async (response) => {
            if (response.status === 202) return this.readPendingOperation(response, baseUrl, externalId);
            const offer = await parseAllegroResponse(response, AllegroPublicationSchema);
            this.ensureOfferMatches(offer.id, externalId);
            return null;
        }, { patch, redirect: 'manual', acceptLanguage: 'pl-PL' });
        if (deferConfirmation) return pending;
        const deadline = Date.now() + 40_000;
        while (pending) {
            const { operationId, retryAfterMs } = pending;
            if (Date.now() + retryAfterMs >= deadline) {
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502,
                    'Allegro nadal przetwarza zmianę. Sprawdź ofertę przed ponowieniem zapisu.');
            }
            await delay(retryAfterMs);
            pending = await requestAllegro(baseUrl, accessToken, offerOperationPath(externalId, operationId), async (response) => {
                if (response.status === 202) return this.readPendingOperation(response, baseUrl, externalId, operationId);
                if (response.status !== 303) throw await readAllegroResponseError(response);
                await response.body?.cancel().catch(() => undefined);
                return null;
            }, { redirect: 'manual', acceptLanguage: 'pl-PL' });
        }
    }

    static getOffers(baseUrl: string, accessToken: string, { limit, offset }: Required<MarketplaceListingsPageOptions>) {
        return requestAllegro(baseUrl, accessToken, 'sale/offers', AllegroOffersSchema, {
            query: { limit: String(limit), offset: String(offset) },
        });
    }

    private static async readPendingOperation(response: Response, baseUrl: string, externalId: string, pendingOperationId?: string) {
        await response.body?.cancel().catch(() => undefined);
        const locationHeader = response.headers.get('location');
        let operationId = pendingOperationId;
        if (locationHeader) {
            const location = new URL(locationHeader, baseUrl);
            const operationPath = new URL(`${productOfferPath(externalId)}/operations/`, baseUrl);
            operationId = location.origin === operationPath.origin && location.pathname.startsWith(operationPath.pathname)
                ? location.pathname.slice(operationPath.pathname.length) : undefined;
        }
        if (!operationId || !AllegroPublicationOperationIdSchema.safeParse(operationId).success) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Allegro nie zwróciło poprawnego identyfikatora operacji. Sprawdź status oferty przed ponowieniem zmiany.');
        }
        const seconds = Number(response.headers.get('retry-after') ?? 5);
        return { operationId, retryAfterMs: Number.isFinite(seconds) ? Math.max(1000, seconds * 1000) : 5000 };
    }

    private static async readPublication(response: Response, baseUrl: string, externalId: string, pendingOperationId?: string): Promise<MarketplacePublicationResult> {
        if (response.status === 202) {
            const pending = await this.readPendingOperation(response, baseUrl, externalId, pendingOperationId);
            return { publicationStatus: null, ...pending, error: null };
        }
        const offer = await parseAllegroResponse(response, AllegroPublicationSchema);
        this.ensureOfferMatches(offer.id, externalId);
        return this.publicationResult(offer);
    }

    private static publicationResult(offer: z.infer<typeof AllegroPublicationSchema>): MarketplacePublicationResult {
        return {
            publicationStatus: offer.publication.status,
            externalUrl: allegroOfferUrl(offer.id, offer.publication.status),
            operationId: null,
            retryAfterMs: 0,
            error: offer.validation?.errors?.map((error) => error.userMessage || error.code).join('\n') || null,
        };
    }

    private static ensureOfferMatches(id: string, externalId: string) {
        if (id !== externalId) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Allegro zwróciło inną ofertę niż żądana.');
        }
    }
}
