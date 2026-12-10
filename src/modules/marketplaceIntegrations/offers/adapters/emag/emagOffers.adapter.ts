import { IntegrationEnvironment } from '@prisma/client';
import { setTimeout as delay } from 'node:timers/promises';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { EmagConnectionSchema } from '../../../providers/emag/emagConnection.schema';
import type { MarketplaceOffersAdapter, MarketplaceListingsPage, MarketplaceListingsPageOptions } from '../../types/offers.types';
import type { EmagListingEditFeatures, EmagListingEditOptions, MarketplaceListingDetails, MarketplaceListingPublication } from '../../types/offers.response.types';
import type { MarketplaceListingUpdate } from '../../types/offers.request.types';
import { EmagOffersApiClient } from './emagOffers.apiClient';
import { EmagOffersQuerySchema } from './emagOffers.schema';
import { mapEmagOfferDetails, mapEmagPublicationStatus } from './emagOffers.mapper';
import type { EmagOfferCategory, EmagOfferDetails } from './emagOffers.schema';
import { buildEmagOfferPatch, confirmsEmagOfferPatch, getEmagOfferEditOptions } from './editing/emagOfferUpdate';
import {
    buildEmagProductSave, confirmsEmagDocumentation, getEmagCategoryParameters, getEmagDocumentationOfferData,
    getEmagDocumentationOptions, getEmagDocumentationVersion,
} from './editing/emagOfferDocumentation';

const publicBaseUrls = {
    RO: 'https://www.emag.ro',
    BG: 'https://www.emag.bg',
    HU: 'https://www.emag.hu',
};

type EmagConnection = ReturnType<typeof EmagConnectionSchema.parse>;

export class EmagOffersAdapter implements MarketplaceOffersAdapter {
    async setListingPublication(context: MarketplaceConnectionContext, externalId: string, status: 'ACTIVE' | 'ENDED'): Promise<MarketplaceListingPublication> {
        const { baseUrl, username, password } = this.ensureConnectionConfiguration(context);
        const offerStatus = status === 'ACTIVE' ? 1 : 0;
        await EmagOffersApiClient.updateOffer(baseUrl, username, password, externalId, { status: offerStatus });
        const offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
        return {
            publicationStatus: mapEmagPublicationStatus(offer.status),
            operationId: null,
            retryAfterMs: 0,
            error: offer.status === offerStatus ? null : 'eMAG nie potwierdził zmiany statusu oferty. Sprawdź aktualny status przed ponowieniem.',
        };
    }

    async getListingPublication(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingPublication> {
        const { baseUrl, username, password } = this.ensureConnectionConfiguration(context);
        const offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
        return { publicationStatus: mapEmagPublicationStatus(offer.status), operationId: null, retryAfterMs: 0, error: null };
    }

    async getListingDetails(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingDetails> {
        const connection = this.ensureConnectionConfiguration(context);
        const { baseUrl, username, password } = connection;
        const offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
        return this.loadListingDetails(connection, offer);
    }

    async getListingEditOptions(context: MarketplaceConnectionContext, externalId: string): Promise<EmagListingEditOptions> {
        const { baseUrl, username, password, market } = this.ensureConnectionConfiguration(context);
        const offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId, AbortSignal.timeout(15_000));
        const warnings: string[] = [];
        let vatRate = null;
        if (offer.sale_price != null && offer.vat_id != null) {
            try {
                vatRate = await EmagOffersApiClient.getVatRate(baseUrl, username, password, offer.vat_id, AbortSignal.timeout(5_000));
            } catch (error) {
                if (!(error instanceof AppError)) throw error;
                warnings.push(error.message);
            }
        }
        const options = getEmagOfferEditOptions(offer, vatRate, market);
        options.warnings.push(...warnings);
        const missingContent = [!offer.description?.trim() ? 'opisu' : null, !offer.images?.length ? 'zdjęć' : null].filter(Boolean);
        const hasCrossBorderWarning = market !== 'RO' && missingContent.length > 0;
        if (hasCrossBorderWarning) {
            options.warnings.push(
                `API eMAG nie udostępnia ${missingContent.join(' ani ')} tej oferty na rynku ${market}. `
                + 'Jeśli oferta została automatycznie przeniesiona z Rumunii, sprawdź i edytuj jej treść w ofercie źródłowej na rynku RO.',
            );
        }
        const access = getEmagDocumentationOfferData(offer, market);
        if (!access.data) {
            options.warnings.push(access.error);
            return { ...options, documentation: null };
        }
        if (!offer.handling_time?.length) {
            options.warnings.push('Nie udało się odczytać czasu realizacji z eMAG. Przy zapisie treści magazyn nr 1 otrzyma czas realizacji 0 dni (wysyłka tego samego dnia).');
        }
        const documentation = getEmagDocumentationOptions(offer);
        if (!documentation.images && !hasCrossBorderWarning) options.warnings.push('eMAG nie udostępnił aktualnej galerii do edycji.');
        if (!documentation.canLoadParameters) {
            options.warnings.push('eMAG nie udostępnił definicji kategorii lub aktualnych wartości potrzebnych do edycji parametrów.');
        }
        return { ...options, documentation };
    }

    async getListingEditFeatures(context: MarketplaceConnectionContext, externalId: string): Promise<EmagListingEditFeatures> {
        const { baseUrl, username, password, market } = this.ensureConnectionConfiguration(context);
        const offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId, AbortSignal.timeout(15_000));
        const access = getEmagDocumentationOfferData(offer, market);
        if (!access.data) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, access.error);
        const { category, incomplete } = offer.category_id && offer.characteristics != null
            ? await EmagOffersApiClient.getCategoryForEditing(baseUrl, username, password, offer.category_id, AbortSignal.timeout(12_000))
            : { category: null, incomplete: false };
        return {
            version: getEmagDocumentationVersion(offer),
            categoryName: category?.name ?? null,
            parameters: getEmagCategoryParameters(offer, category),
            warnings: incomplete ? ['eMAG udostępnił tylko część wartości parametrów w wyznaczonym czasie.'] : [],
        };
    }

    async updateListing(context: MarketplaceConnectionContext, externalId: string, input: MarketplaceListingUpdate) {
        const connection = this.ensureConnectionConfiguration(context);
        const { baseUrl, username, password, market } = connection;
        let offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
        let category: EmagOfferCategory | null = null;
        let incompleteDictionary = false;
        if (input.emag?.parameters && offer.category_id) {
            const access = getEmagDocumentationOfferData(offer, market);
            if (!access.data) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, access.error);
            const result = await EmagOffersApiClient.getCategoryForEditing(baseUrl, username, password, offer.category_id, AbortSignal.timeout(20_000));
            category = result.category;
            incompleteDictionary = result.incomplete;
            offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
        }
        const vatRate = input.grossPrice !== undefined && offer.vat_id != null
            ? await EmagOffersApiClient.getVatRate(baseUrl, username, password, offer.vat_id)
            : null;
        const patch = buildEmagOfferPatch(offer, input, vatRate, market);
        const product = input.emag ? buildEmagProductSave(offer, category, input.emag, patch, market, incompleteDictionary) : null;
        if (product) {
            try {
                await EmagOffersApiClient.updateProduct(baseUrl, username, password, externalId, product);
            } catch (error) {
                if (!(error instanceof AppError) || error.statusCode !== 502) throw error;
                throw new AppError(error.name, error.statusCode,
                    `eMAG nie potwierdził zapisu dokumentacji. ${error.message} Sprawdź aktualną treść oraz warunki sprzedaży przed ponowieniem.`);
            }
        } else {
            await EmagOffersApiClient.updateOffer(baseUrl, username, password, externalId, patch);
        }

        try {
            for (let attempt = 0; attempt < 3; attempt++) {
                if (attempt > 0) await delay(1_000);
                const current = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
                if (!confirmsEmagOfferPatch(current, offer, patch)) continue;
                const details = await this.loadListingDetails(connection, current);
                if (product && !confirmsEmagDocumentation(current, product) && !current.validation_status.some(({ value }) => value === 11 || value === 12)) {
                    details.messages.push({ type: 'warning', message: 'eMAG przyjął dokumentację. Zmienione treści mogą pojawić się w podglądzie po weryfikacji.' });
                }
                return details;
            }
        } catch (error) {
            if (!(error instanceof AppError)) throw error;
            throw new AppError(error.name, error.statusCode,
                `eMAG przyjął zapis, ale odczyt potwierdzenia się nie powiódł. ${error.message}`);
        }
        throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502,
            'eMAG przyjął zapis, ale nowe wartości nie są jeszcze widoczne w API. Sprawdź aktualne dane oferty przed ponowieniem zapisu.');
    }

    private async loadListingDetails({ baseUrl, username, password }: EmagConnection, offer: EmagOfferDetails): Promise<MarketplaceListingDetails> {
        let category: EmagOfferCategory | null = null;
        let vatRate: string | null = null;
        const messages: MarketplaceListingDetails['messages'] = [];
        const [categories, vatRates] = await Promise.allSettled([
            offer.category_id ? EmagOffersApiClient.getCategory(baseUrl, username, password, offer.category_id) : Promise.resolve(null),
            offer.vat_id != null ? EmagOffersApiClient.getVatRate(baseUrl, username, password, offer.vat_id) : Promise.resolve(null),
        ]);
        if (categories.status === 'fulfilled' && categories.value) {
            category = categories.value.results.find((item) => item.id === offer.category_id) ?? null;
            if (!category) messages.push({ type: 'warning', message: 'eMAG nie zwrócił definicji kategorii oferty.' });
        } else if (categories.status === 'rejected') {
            const reason = categories.reason instanceof AppError ? categories.reason.message : 'Błąd odczytu danych.';
            messages.push({ type: 'warning', message: `Nie udało się pobrać nazw kategorii i parametrów. ${reason}` });
        }
        if (vatRates.status === 'fulfilled' && vatRates.value) {
            vatRate = vatRates.value;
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
