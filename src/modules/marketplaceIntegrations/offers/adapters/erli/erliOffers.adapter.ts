import { IntegrationEnvironment } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { ErliConnectionSchema } from '../../../providers/erli/erliConnection.schema';
import type { MarketplaceOffersAdapter, MarketplaceListingsPage, MarketplaceListingsPageOptions } from '../../types/offers.types';
import type { MarketplaceListingPublication } from '../../types/offers.response.types';
import type { MarketplaceListingUpdate } from '../../types/offers.request.types';
import { ErliOffersApiClient } from './erliOffers.apiClient';
import { ErliOffersQuerySchema } from './erliOffers.schema';
import { mapErliListingEditOptions, mapErliOfferDetails, mapErliPublicationStatus } from './erliOffers.mapper';
import { buildErliOfferPatch } from './editing/erliOfferUpdate';
import { buildErliParameterPatch, loadErliCategoryParameters } from './editing/erliOfferParameters';

export class ErliOffersAdapter implements MarketplaceOffersAdapter {
    async setListingPublication(context: MarketplaceConnectionContext, externalId: string, status: 'ACTIVE' | 'ENDED'): Promise<MarketplaceListingPublication> {
        const { baseUrl, apiKey } = this.ensureConnectionConfiguration(context);
        const targetStatus = status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE';
        const current = await this.getListingPublication(context, externalId);
        if (current.publicationStatus === 'ENDED') {
            return { ...current, error: 'Oferta jest zarchiwizowana w ERLI.' };
        }
        if (current.publicationStatus === targetStatus) {
            return current;
        }

        await ErliOffersApiClient.updateOffer(baseUrl, apiKey, externalId, { status: status === 'ACTIVE' ? 'active' : 'inactive' });
        const confirmed = await this.getListingPublication(context, externalId);
        if (confirmed.publicationStatus !== targetStatus) {
            return { ...confirmed, error: 'ERLI nie potwierdziło zmiany statusu oferty. Sprawdź aktualny status przed ponowieniem.' };
        }
        return confirmed;
    }

    async getListingPublication(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingPublication> {
        const { baseUrl, apiKey } = this.ensureConnectionConfiguration(context);
        const offer = await ErliOffersApiClient.getOffer(baseUrl, apiKey, externalId);
        return { publicationStatus: mapErliPublicationStatus(offer), operationId: null, retryAfterMs: 0, error: null };
    }

    async getListingDetails(context: MarketplaceConnectionContext, externalId: string) {
        const { baseUrl, apiKey } = this.ensureConnectionConfiguration(context);
        const offer = await ErliOffersApiClient.getOffer(baseUrl, apiKey, externalId);
        return mapErliOfferDetails(offer);
    }

    async getListingEditOptions(context: MarketplaceConnectionContext, externalId: string) {
        const { baseUrl, apiKey } = this.ensureConnectionConfiguration(context);
        const offer = await ErliOffersApiClient.getOffer(baseUrl, apiKey, externalId, true);
        if (offer.archived || offer.frozen?.externalAttributes) {
            return mapErliListingEditOptions(offer, null, null);
        }
        try {
            const { options } = await loadErliCategoryParameters(baseUrl, apiKey, offer);
            return mapErliListingEditOptions(offer, options, null);
        } catch (error) {
            if (!(error instanceof AppError)) throw error;
            return mapErliListingEditOptions(offer, null, error.message);
        }
    }

    async updateListing(context: MarketplaceConnectionContext, externalId: string, input: MarketplaceListingUpdate) {
        const { baseUrl, apiKey } = this.ensureConnectionConfiguration(context);
        const parameters = input.erli?.parameters;
        const offer = await ErliOffersApiClient.getOffer(baseUrl, apiKey, externalId, Boolean(parameters));
        const patch = buildErliOfferPatch(offer, input);
        if (!parameters && Object.keys(patch).length === 0) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Przekazane wartości są już zapisane w ofercie ERLI.');
        }
        const externalAttributes = parameters ? await buildErliParameterPatch(baseUrl, apiKey, offer, parameters) : undefined;
        await ErliOffersApiClient.updateOffer(baseUrl, apiKey, externalId, { ...patch, externalAttributes });
        return { pending: true as const, details: mapErliOfferDetails(offer) };
    }

    async getListings(context: MarketplaceConnectionContext, options: MarketplaceListingsPageOptions = {}): Promise<MarketplaceListingsPage> {
        const { baseUrl, apiKey } = this.ensureConnectionConfiguration(context);
        const query = ErliOffersQuerySchema.parse(options);
        const offers = await ErliOffersApiClient.getOffers(baseUrl, apiKey, query);

        // ERLI uses the last marketplaceId as a numeric cursor, rather than a row offset.
        let lastMarketplaceId = query.offset;
        for (const offer of offers) {
            if (offer.marketplaceId <= lastMarketplaceId) {
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'ERLI zwróciło nieprawidłową paginację ofert.');
            }
            lastMarketplaceId = offer.marketplaceId;
        }
        const hasNextPage = offers.length === query.limit;

        return {
            listings: offers.map((offer) => ({
                externalId: offer.externalId,
                externalReference: offer.sku ?? null,
                externalUrl: offer.slug && !offer.archived
                    ? `https://erli.pl/produkt/${encodeURIComponent(offer.slug)},${offer.marketplaceId}`
                    : null,
                publicationStatus: mapErliPublicationStatus(offer),
            })),
            totalCount: null,
            nextOffset: hasNextPage ? lastMarketplaceId : null,
        };
    }

    private ensureConnectionConfiguration(context: MarketplaceConnectionContext) {
        if (!context.apiKey) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma zapisanego tokenu API ERLI.');
        }
        if (context.environment !== IntegrationEnvironment.PRODUCTION) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Środowisko testowe ERLI nie jest jeszcze obsługiwane.');
        }
        const parsed = ErliConnectionSchema.safeParse({ baseUrl: context.baseUrl, apiKey: context.apiKey });
        if (!parsed.success) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma poprawnego adresu API lub tokenu API ERLI.');
        }
        return parsed.data;
    }
}
