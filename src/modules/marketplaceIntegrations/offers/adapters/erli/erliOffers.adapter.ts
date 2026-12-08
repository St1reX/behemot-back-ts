import { IntegrationEnvironment } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { ErliConnectionSchema } from '../../../providers/erli/erliConnection.schema';
import type { MarketplaceOffersAdapter, MarketplaceListingPublication, MarketplaceListingsPage, MarketplaceListingsPageOptions } from '../../types/offers.types';
import { ErliOffersApiClient } from './erliOffers.apiClient';
import { ErliOffersQuerySchema } from './erliOffers.schema';
import { mapErliOfferDetails, mapErliPublicationStatus } from './erliOfferDetails.mapper';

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

        await ErliOffersApiClient.updateOfferStatus(baseUrl, apiKey, externalId, status === 'ACTIVE' ? 'active' : 'inactive');
        const confirmed = await this.getListingPublication(context, externalId);
        if (confirmed.publicationStatus !== targetStatus) {
            return { ...confirmed, error: 'ERLI nie potwierdziło zmiany statusu oferty. Sprawdź aktualny status przed ponowieniem.' };
        }
        return confirmed;
    }

    async getListingPublication(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingPublication> {
        const offer = await this.getOffer(context, externalId);
        return { publicationStatus: mapErliPublicationStatus(offer), operationId: null, retryAfterMs: 0, error: null };
    }

    async getListingDetails(context: MarketplaceConnectionContext, externalId: string) {
        return mapErliOfferDetails(await this.getOffer(context, externalId));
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

    private async getOffer(context: MarketplaceConnectionContext, externalId: string) {
        const { baseUrl, apiKey } = this.ensureConnectionConfiguration(context);
        const offer = await ErliOffersApiClient.getOffer(baseUrl, apiKey, externalId);
        if (offer.externalId !== externalId) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'ERLI zwróciło inną ofertę niż żądana.');
        }
        return offer;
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
