import { throwAllegroError } from '../../../providers/allegro/allegro.errors';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { parseAllegroResponse } from '../../../providers/allegro/allegro.response';
import { AllegroOfferCategorySchema, AllegroOfferDetailsSchema, AllegroOffersQuerySchema, AllegroOffersSchema, AllegroPublicationSchema, AllegroPublicationErrorsSchema, AllegroPublicationOperationIdSchema } from './allegroOffers.schema';
import type { MarketplaceListingPublication, MarketplaceListingsPageOptions } from '../../types/offers.types';

export class AllegroOffersApiClient {
    static async publicationRequest(baseUrl: string, accessToken: string, externalId: string, options: { status?: 'ACTIVE' | 'ENDED'; operationId?: string } = {}): Promise<MarketplaceListingPublication> {
        const offerPath = `sale/product-offers/${encodeURIComponent(externalId)}`;
        const url = new URL(options.operationId ? `${offerPath}/operations/${encodeURIComponent(options.operationId)}` : offerPath, baseUrl);
        try {
            const response = await fetch(url, {
                method: options.status ? 'PATCH' : 'GET',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/vnd.allegro.public.v1+json',
                    'Content-Type': 'application/vnd.allegro.public.v1+json',
                    'Accept-Language': 'pl-PL',
                    'User-Agent': 'Behemot/1.0',
                },
                body: options.status ? JSON.stringify({ publication: { status: options.status } }) : undefined,
                signal: AbortSignal.timeout(10_000),
                redirect: 'manual',
            });
            if (response.status === 202) {
                const location = new URL(response.headers.get('location') ?? '', baseUrl);
                const prefix = `/${offerPath}/operations/`;
                const operationId = location.pathname.startsWith(prefix) ? location.pathname.slice(prefix.length) : '';
                // Never follow a marketplace-supplied URL with our bearer token.
                if (location.origin !== new URL(baseUrl).origin || !AllegroPublicationOperationIdSchema.safeParse(operationId).success) {
                    await response.body?.cancel();
                    throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Allegro nie zwróciło poprawnego identyfikatora operacji. Sprawdź status oferty przed ponowieniem zmiany.');
                }
                const seconds = Number(response.headers.get('retry-after') ?? 5);
                await response.body?.cancel();
                return { publicationStatus: null, operationId, retryAfterMs: Number.isFinite(seconds) ? Math.max(1000, seconds * 1000) : 5000, error: null };
            }
            if (response.status === 303 && options.operationId) {
                await response.body?.cancel();
                return this.publicationRequest(baseUrl, accessToken, externalId);
            }
            if (!response.ok) {
                if (response.status === 403) {
                    await response.body?.cancel();
                    throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Brak uprawnień do zmiany ofert Allegro. Połącz konto ponownie i zatwierdź dostęp do odczytu i zapisu ofert.');
                }
                if ([400, 409, 422].includes(response.status)) {
                    const parsed = AllegroPublicationErrorsSchema.safeParse(await response.json().catch(() => undefined));
                    const message = parsed.success ? parsed.data.errors.map((error) => error.userMessage || error.code).join('\n') : 'Allegro odrzuciło zmianę statusu oferty.';
                    if (options.operationId && response.status === 422) {
                        const current = await this.publicationRequest(baseUrl, accessToken, externalId);
                        return { ...current, error: message };
                    }
                    throw new AppError(ErrorNames.VALIDATION_ERROR, 422, message);
                }
                if (response.status === 404) {
                    await response.body?.cancel();
                    if (options.operationId) {
                        const current = await this.publicationRequest(baseUrl, accessToken, externalId);
                        return { ...current, error: 'Nie znaleziono operacji w Allegro. Odczytano aktualny status oferty; żądana zmiana nie została potwierdzona.' };
                    }
                    throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono oferty lub operacji w Allegro.');
                }
            }
            const offer = await parseAllegroResponse(response, AllegroPublicationSchema);
            if (offer.id !== externalId) {
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Allegro zwróciło inną ofertę niż żądana.');
            }
            return {
                publicationStatus: offer.publication.status, operationId: null, retryAfterMs: 0,
                error: offer.validation?.errors?.map((error) => error.userMessage || error.code).join('\n') || null,
            };
        } catch (error) {
            throwAllegroError(error);
        }
    }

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
