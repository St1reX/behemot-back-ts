import { IntegrationEnvironment } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { EmagConnectionSchema } from '../../../providers/emag/emagConnection.schema';
import type { MarketplaceOffersAdapter, MarketplaceListingDetails, MarketplaceListingPublication, MarketplaceListingsPage, MarketplaceListingsPageOptions } from '../../types/offers.types';
import { EmagOffersApiClient } from './emagOffers.apiClient';
import { EmagOffersQuerySchema } from './emagOffers.schema';
import { mapEmagOfferDetails, mapEmagPublicationStatus } from './emagOfferDetails.mapper';
import type { EmagOfferCategory } from './emagOffers.schema';

const publicBaseUrls = {
    RO: 'https://www.emag.ro',
    BG: 'https://www.emag.bg',
    HU: 'https://www.emag.hu',
};

export class EmagOffersAdapter implements MarketplaceOffersAdapter {
    async setListingPublication(context: MarketplaceConnectionContext, externalId: string, status: 'ACTIVE' | 'ENDED'): Promise<MarketplaceListingPublication> {
        const connection = this.ensureConnectionConfiguration(context);
        const offerStatus = status === 'ACTIVE' ? 1 : 0;
        await EmagOffersApiClient.updateOfferStatus(connection.baseUrl, connection.username, connection.password, externalId, offerStatus);
        const offer = await this.getOffer(connection, externalId);
        return {
            publicationStatus: mapEmagPublicationStatus(offer.status),
            operationId: null,
            retryAfterMs: 0,
            error: offer.status === offerStatus ? null : 'eMAG nie potwierdził zmiany statusu oferty. Sprawdź aktualny status przed ponowieniem.',
        };
    }

    async getListingPublication(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingPublication> {
        const offer = await this.getOffer(this.ensureConnectionConfiguration(context), externalId);
        return { publicationStatus: mapEmagPublicationStatus(offer.status), operationId: null, retryAfterMs: 0, error: null };
    }

    async getListingDetails(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingDetails> {
        const connection = this.ensureConnectionConfiguration(context);
        const { baseUrl, username, password } = connection;
        const offer = await this.getOffer(connection, externalId);
        let category: EmagOfferCategory | null = null;
        let vatRate: string | null = null;
        const messages: MarketplaceListingDetails['messages'] = [];
        const [categories, vatRates] = await Promise.allSettled([
            offer.category_id ? EmagOffersApiClient.getCategory(baseUrl, username, password, offer.category_id) : Promise.resolve(null),
            offer.vat_id !== null && offer.vat_id !== undefined ? EmagOffersApiClient.getVatRates(baseUrl, username, password) : Promise.resolve(null),
        ]);
        if (categories.status === 'fulfilled' && categories.value) {
            category = categories.value.results.find((item) => item.id === offer.category_id) ?? null;
            if (!category) messages.push({ type: 'warning', message: 'eMAG nie zwrócił definicji kategorii oferty.' });
        } else if (categories.status === 'rejected') {
            const reason = categories.reason instanceof AppError ? categories.reason.message : 'Błąd odczytu danych.';
            messages.push({ type: 'warning', message: `Nie udało się pobrać nazw kategorii i parametrów. ${reason}` });
        }
        if (vatRates.status === 'fulfilled' && vatRates.value) {
            vatRate = vatRates.value.results.find((item) => item.vat_id === offer.vat_id)?.vat_rate ?? null;
        }
        if (vatRate === null && offer.sale_price !== null && offer.sale_price !== undefined) {
            const reason = vatRates.status === 'rejected' && vatRates.reason instanceof AppError ? ` ${vatRates.reason.message}` : '';
            messages.push({ type: 'warning', message: `Nie udało się ustalić stawki VAT oferty. Cena brutto jest niedostępna.${reason}` });
        }
        return mapEmagOfferDetails(offer, category, vatRate, messages);
    }

    async getListings(context: MarketplaceConnectionContext, options: MarketplaceListingsPageOptions = {}): Promise<MarketplaceListingsPage> {
        const { baseUrl, market, username, password } = this.ensureConnectionConfiguration(context);
        const query = EmagOffersQuerySchema.parse(options);
        const page = await EmagOffersApiClient.getOffers(baseUrl, username, password, query);
        const nextOffset = query.offset + page.results.length;

        return {
            listings: page.results.map((offer) => ({
                externalId: offer.id,
                externalReference: offer.part_number ?? null,
                externalUrl: offer.part_number_key
                    ? `${publicBaseUrls[market]}/product/pd/${encodeURIComponent(offer.part_number_key)}/`
                    : null,
                publicationStatus: mapEmagPublicationStatus(offer.status),
            })),
            totalCount: null,
            nextOffset: page.results.length === query.limit ? nextOffset : null,
        };
    }

    private async getOffer({ baseUrl, username, password }: { baseUrl: string; username: string; password: string }, externalId: string) {
        const response = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
        if (response.results.length === 0) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono oferty w eMAG.');
        }
        if (response.results.length !== 1 || response.results[0].id !== externalId) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'eMAG zwrócił inne oferty niż żądana.');
        }
        return response.results[0];
    }

    private ensureConnectionConfiguration(context: MarketplaceConnectionContext) {
        if (context.environment !== IntegrationEnvironment.PRODUCTION) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Środowisko testowe eMAG nie jest jeszcze obsługiwane.');
        }
        const parsed = EmagConnectionSchema.safeParse({
            baseUrl: context.baseUrl,
            market: context.market,
            username: context.username,
            password: context.password,
        });
        if (!parsed.success) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja eMAG nie ma poprawnego adresu API, rynku, e-maila lub hasła.');
        }
        return parsed.data;
    }
}
