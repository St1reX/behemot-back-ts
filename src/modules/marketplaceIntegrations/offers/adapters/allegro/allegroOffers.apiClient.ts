import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { readAllegroPublicationError, throwAllegroPublicationError } from '../../../providers/allegro/allegro.errors';
import { requestAllegro } from '../../../providers/allegro/allegro.request';
import { parseAllegroResponse } from '../../../providers/allegro/allegro.response';
import type { MarketplaceListingPublication, MarketplaceListingsPageOptions } from '../../types/offers.types';
import {
    AllegroOfferCategorySchema, AllegroOfferDetailsSchema, AllegroOffersQuerySchema, AllegroOffersSchema,
    AllegroPublicationOperationIdSchema, AllegroPublicationSchema,
} from './allegroOffers.schema';

function productOfferPath(externalId: string) {
    return `sale/product-offers/${encodeURIComponent(externalId)}`;
}

export class AllegroOffersApiClient {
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
        return requestAllegro(baseUrl, accessToken, `${productOfferPath(externalId)}/operations/${encodeURIComponent(operationId)}`, async (response) => {
            if (response.status === 303) {
                await response.body?.cancel().catch(() => undefined);
                return this.getOfferPublication(baseUrl, accessToken, externalId);
            }
            if (response.status === 404 || response.status === 422) {
                const error = await readAllegroPublicationError(response);
                const current = await this.getOfferPublication(baseUrl, accessToken, externalId);
                return { ...current, error };
            }
            return this.readPublication(response, baseUrl, externalId);
        }, { redirect: 'manual', acceptLanguage: 'pl-PL' });
    }

    static async getOffer(baseUrl: string, accessToken: string, externalId: string) {
        const offer = await requestAllegro(baseUrl, accessToken, productOfferPath(externalId), AllegroOfferDetailsSchema, {
            acceptLanguage: 'pl-PL',
            notFoundMessage: 'Nie znaleziono oferty w Allegro.',
        });
        this.ensureOfferMatches(offer.id, externalId);
        return offer;
    }

    static getCategory(baseUrl: string, accessToken: string, categoryId: string) {
        return requestAllegro(baseUrl, accessToken, `sale/categories/${encodeURIComponent(categoryId)}`, AllegroOfferCategorySchema, {
            acceptLanguage: 'pl-PL',
        });
    }

    static async getOffers(baseUrl: string, accessToken: string, options: MarketplaceListingsPageOptions = {}) {
        const { limit, offset } = AllegroOffersQuerySchema.parse(options);
        return requestAllegro(baseUrl, accessToken, 'sale/offers', AllegroOffersSchema, {
            query: { limit: String(limit), offset: String(offset) },
        });
    }

    private static async readPublication(response: Response, baseUrl: string, externalId: string): Promise<MarketplaceListingPublication> {
        if (response.status === 202) {
            await response.body?.cancel().catch(() => undefined);
            const location = new URL(response.headers.get('location') ?? '', baseUrl);
            const operationPath = new URL(`${productOfferPath(externalId)}/operations/`, baseUrl);
            const operationId = location.pathname.startsWith(operationPath.pathname) ? location.pathname.slice(operationPath.pathname.length) : '';
            // Poll only a verified operation ID on the configured Allegro origin.
            if (location.origin !== operationPath.origin || !AllegroPublicationOperationIdSchema.safeParse(operationId).success) {
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Allegro nie zwróciło poprawnego identyfikatora operacji. Sprawdź status oferty przed ponowieniem zmiany.');
            }
            const seconds = Number(response.headers.get('retry-after') ?? 5);
            return { publicationStatus: null, operationId, retryAfterMs: Number.isFinite(seconds) ? Math.max(1000, seconds * 1000) : 5000, error: null };
        }
        if (!response.ok) await throwAllegroPublicationError(response);

        const offer = await parseAllegroResponse(response, AllegroPublicationSchema);
        this.ensureOfferMatches(offer.id, externalId);
        return {
            publicationStatus: offer.publication.status,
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
