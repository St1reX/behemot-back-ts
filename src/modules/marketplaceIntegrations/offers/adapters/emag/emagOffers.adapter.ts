import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { requireEmagConnection } from '../../../providers/emag/emagConnection';
import type { ListingUpdateSync, MarketplaceListingCategoriesQuery, MarketplaceListingDeletion, MarketplaceListingDeletionTarget, MarketplaceListingDraft, MarketplaceListingDraftResult, MarketplaceOffersAdapter, MarketplaceListingsPage, MarketplaceListingsPageOptions, MarketplacePublicationResult } from '../../types/offers.types';
import type { EmagListingEditFeatures, MarketplaceListingDetails, MarketplaceListingSetupParameters } from '../../types/offers.response.types';
import type { MarketplaceListingCreationParametersQuery, MarketplaceListingUpdate } from '../../types/offers.request.types';
import { EmagOffersApiClient, emagCategoryValuesPerPage } from './emagOffers.apiClient';
import { emagMaxStock, emagWarehouseId, EmagOffersQuerySchema, type EmagOfferCategory, type EmagOfferDetails } from './emagOffers.schema';
import { mapEmagOfferDetails, mapEmagOfferPreview, mapEmagPublicationStatus } from './emagOffers.mapper';
import { emagMarketLanguages, emagParameterTranslationWarning, translateEmagContent, translateEmagParameterLabels } from './emagOfferTranslations';
import { buildEmagOfferPatch, confirmsEmagOfferPatch } from './editing/emagOfferUpdate';
import { hasApprovedEmagDocumentation, loadEmagEditorOptions } from './editing/emagOfferEditOptions';
import { sanitizeListingHtml } from '../../../../productListingTemplate/utils/rendering/listingHtml';
import {
    buildEmagProductSave, confirmsEmagDocumentation, getEmagCategoryParameters, getEmagDocumentationOfferData,
    getEmagDocumentationVersion,
} from './editing/emagOfferDocumentation';

const publicBaseUrls = {
    RO: 'https://www.emag.ro',
    BG: 'https://www.emag.bg',
    HU: 'https://www.emag.hu',
};

const emagMaxDraftId = 16_777_215;

type EmagConnection = ReturnType<typeof requireEmagConnection>;

function emagOfferUrl(market: EmagConnection['market'], key: EmagOfferDetails['part_number_key']) {
    return key ? `${publicBaseUrls[market]}/product/pd/${encodeURIComponent(key)}/` : null;
}

function getEmagDraftId(listingId: string) {
    // Keep the numeric ID stable so we can recover a draft after an interrupted request.
    const hashPrefix = createHash('sha256').update(listingId).digest().readUIntBE(0, 3);
    return (hashPrefix % emagMaxDraftId) + 1;
}

function normalizeEmagPartNumber(sku: string) {
    return sku.replace(/[\s,;]/g, '');
}

function getEmagDraftError(offer: EmagOfferDetails) {
    if (offer.status !== 0) return 'Oferta eMAG ma inny stan niż szkic.';
    if (offer.validation_status.some(({ value }) => [5, 6, 8, 10, 12].includes(value))) {
        return 'eMAG odrzucił dokumentację lub zablokował produkt. Sprawdź szczegóły oferty.';
    }
    if (offer.offer_validation_status.some(({ value }) => value === 2)) return 'eMAG oznaczył cenę oferty jako nieprawidłową.';
}

export class EmagOffersAdapter implements MarketplaceOffersAdapter {
    async prepareListingDeletion(context: MarketplaceConnectionContext, listing: MarketplaceListingDeletionTarget): Promise<MarketplaceListingDeletion> {
        const { baseUrl, username, password } = requireEmagConnection(context);
        const externalId = listing.externalId ?? String(getEmagDraftId(listing.id));
        const offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId).catch((error: unknown) => {
            if (error instanceof AppError && error.statusCode === 404) return null;
            throw error;
        });
        if (!offer) return { kind: 'deleted' };
        if (!listing.externalId && offer.part_number !== normalizeEmagPartNumber(listing.sku)) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Nie udało się potwierdzić, że oferta eMAG należy do tego produktu.');
        }
        if (offer.status === 2) return { kind: 'publication', publicationStatus: 'ENDED' };

        return async () => {
            await EmagOffersApiClient.updateProduct(baseUrl, username, password, externalId, { status: 2 });
            for (let attempt = 0; attempt < 3; attempt++) {
                if (attempt > 0) await delay(1_000);
                const current = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
                if (current.status === 2) return { kind: 'publication', publicationStatus: 'ENDED' };
            }
            throw new AppError(ErrorNames.CONFLICT, 409, 'eMAG nie potwierdził statusu End of Life (2). Ponów usuwanie produktu.');
        };
    }

    async createListingDraft(context: MarketplaceConnectionContext, draft: MarketplaceListingDraft): Promise<MarketplaceListingDraftResult> {
        if (draft.defaults.channel !== 'EMAG') throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Nieprawidłowe ustawienia eMAG.');
        const { baseUrl, market, username, password } = requireEmagConnection(context);
        const translation = draft.emagTranslations?.[market];
        const { vatId, handlingTimeDays } = draft.defaults.defaults;
        if (vatId == null || handlingTimeDays == null) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Ustaw stawkę VAT i czas wysyłki dla konta eMAG.');
        }
        const partNumber = normalizeEmagPartNumber(draft.sku);
        const categoryId = Number(draft.settings.categoryId);
        if (!partNumber || partNumber.length > 25 || !Number.isInteger(categoryId) || categoryId < 1 || categoryId > 65_535 || draft.quantity > emagMaxStock) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Sprawdź kategorię, długość SKU i stan magazynowy dla eMAG.');
        }
        const id = getEmagDraftId(draft.id);
        const externalId = String(id);
        const read = () => EmagOffersApiClient.getOffer(baseUrl, username, password, externalId).catch((error: unknown) => {
            if (error instanceof AppError && error.statusCode === 404) return null;
            throw error;
        });
        const confirm = (offer: EmagOfferDetails | null, expectedPartNumber: string, error?: string): MarketplaceListingDraftResult => {
            if (!offer?.part_number) throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 503, 'eMAG nie potwierdził jeszcze utworzenia szkicu.');
            if (offer.part_number !== expectedPartNumber) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Identyfikator szkicu jest już zajęty przez inny produkt eMAG.');
            }
            return { externalId, externalUrl: emagOfferUrl(market, offer.part_number_key),
                publicationStatus: mapEmagPublicationStatus(offer.status), error: error ?? getEmagDraftError(offer) };
        };
        const existing = await read();
        if (existing && !draft.submissionStarted) throw new AppError(ErrorNames.CONFLICT, 409, 'Identyfikator szkicu jest już zajęty w eMAG.');
        if (existing || draft.submissionAccepted) return confirm(existing, normalizeEmagPartNumber(draft.submittedSku ?? draft.sku));

        const vatRate = await EmagOffersApiClient.getVatRate(baseUrl, username, password, vatId);
        if (vatRate === null) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'eMAG nie udostępnia wybranej stawki VAT.');
        const price = new Prisma.Decimal(draft.grossPrice).div(new Prisma.Decimal(vatRate).plus(1)).toDecimalPlaces(4);
        const characteristics = draft.settings.parameters.flatMap(({ id, value }) =>
            (value.valuesIds ?? value.values ?? []).map((entry) => ({ id: Number(id), value: entry })));
        await draft.setSubmissionStarted(true);
        try {
            await EmagOffersApiClient.createDraft(baseUrl, username, password, {
                id, category_id: categoryId, part_number: partNumber, brand: draft.producer,
                source_language: !translation && market === 'RO' ? 'pl_PL' : emagMarketLanguages[market],
                status: 0, name: translation?.title ?? draft.title,
                description: sanitizeListingHtml(translation?.description ?? draft.description, false, ['h1']),
                ean: draft.ean ? [draft.ean] : undefined, characteristics,
                images: draft.images.map((url, index) => ({ url, display_type: index === 0 ? 1 : 2 })),
                sale_price: price.toNumber(), min_sale_price: price.toNumber(), max_sale_price: price.plus(0.01).toNumber(),
                currency_type: 'PLN', vat_id: Number(vatId),
                stock: [{ warehouse_id: emagWarehouseId, value: draft.quantity }],
                handling_time: [{ warehouse_id: emagWarehouseId, value: handlingTimeDays }],
            });
        } catch (error) {
            if (error instanceof AppError && error.statusCode !== 429) {
                const saved = await read().catch(() => null);
                if (saved?.part_number === partNumber) {
                    return confirm(saved, partNumber, error.message);
                }
            }
            throw error;
        }
        await draft.markSubmissionAccepted();
        return confirm(await read(), partNumber);
    }

    async getListingCreationCategories(context: MarketplaceConnectionContext, { cursor = 1, includeBranches }: MarketplaceListingCategoriesQuery) {
        const { baseUrl, username, password } = requireEmagConnection(context);
        const pageSize = 100;
        const { results } = await EmagOffersApiClient.listCategories(baseUrl, username, password, cursor, pageSize);
        return {
            categories: results.filter(({ is_allowed }) => includeBranches || is_allowed).map(({ id, name, is_allowed, parent_id }) => ({
                id, name, leaf: is_allowed, parentId: Number(parent_id) ? String(parent_id) : null,
            })),
            nextCursor: results.length === pageSize ? cursor + 1 : null,
        };
    }

    async getListingCreationParameters(
        context: MarketplaceConnectionContext, categoryId: string, { includeOptional, parameterIds, valuesPage, translate }: MarketplaceListingCreationParametersQuery,
    ): Promise<MarketplaceListingSetupParameters> {
        if (!/^[1-9]\d{0,9}$/.test(categoryId) || Number(categoryId) > 4_294_967_295) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Nieprawidłowa kategoria eMAG.');
        }
        const { baseUrl, username, password, market } = requireEmagConnection(context);
        const { category, incomplete } = valuesPage === undefined
            ? await EmagOffersApiClient.getCategoryForEditing(baseUrl, username, password, categoryId, {
                parameterIds: parameterIds ? new Set(parameterIds) : undefined, includeOptional,
            })
            : { category: await EmagOffersApiClient.getListingCategoryPage(baseUrl, username, password, categoryId, valuesPage), incomplete: false };
        if (!category) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono kategorii w eMAG.');
        const fields = getEmagCategoryParameters({ characteristics: [], family: null }, category);
        const fullDictionaries = new Set(category.characteristics?.filter(({ values }) =>
            (values?.length ?? 0) >= emagCategoryValuesPerPage).map(({ id }) => id));
        const warnings: string[] = [];
        if (incomplete) warnings.push('Nie udało się pobrać wszystkich wartości parametrów z eMAG.');
        if ((valuesPage === undefined || valuesPage === 1) && fields.some(({ required, editable }) => required && !editable)) {
            warnings.push('Część wymaganych parametrów tej kategorii wymaga dodatkowego wyboru lub słownika z eMAG.');
        }
        const source = market.toLowerCase();
        const translateNames = valuesPage === undefined || translate === 'names' || translate === 'true';
        const translateValues = valuesPage === undefined || translate === 'values' || translate === 'true';
        const translationFields = valuesPage !== undefined && parameterIds
            ? fields.filter(({ id }) => parameterIds.includes(id)) : fields;
        const translations = translateNames || translateValues ? await translateEmagParameterLabels([{
            source, labels: [
                ...(translateNames ? translationFields.map(({ name }) => name) : []),
                ...(translateValues ? translationFields.flatMap(({ dictionary }) => dictionary) : []),
            ],
        }]) : null;
        if (translations?.incomplete) warnings.push(emagParameterTranslationWarning);
        return {
            parameters: fields.map((field) => ({
                id: field.id, name: (translateNames ? translations?.label(source, field.name) : null) ?? field.name,
                unit: null, required: field.required, editable: field.editable,
                type: field.allowCustomValues ? field.numeric ? 'float' : 'string' : 'dictionary',
                dictionary: field.dictionary.map((value) => ({
                    id: value, value: (translateValues ? translations?.label(source, value) : null) ?? value,
                })),
                ...(valuesPage !== undefined && field.editable && !field.allowCustomValues
                    ? { hasMoreValues: fullDictionaries.has(field.id) } : {}),
                restrictions: { multipleChoices: field.multiple, allowedNumberOfValues: field.multiple ? 100 : 1, maxLength: 255 },
            })),
            warnings,
        };
    }

    async setListingPublication(context: MarketplaceConnectionContext, externalId: string, status: 'ACTIVE' | 'ENDED'): Promise<MarketplacePublicationResult> {
        const { baseUrl, username, password } = requireEmagConnection(context);
        const offerStatus = status === 'ACTIVE' ? 1 : 0;
        await EmagOffersApiClient.updateOffer(baseUrl, username, password, externalId, { status: offerStatus });
        const current = await this.getListingPublication(context, externalId);
        return current.publicationStatus === mapEmagPublicationStatus(offerStatus) ? current
            : { ...current, error: 'eMAG nie potwierdził zmiany statusu oferty. Sprawdź aktualny status przed ponowieniem.' };
    }

    async getListingPublication(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplacePublicationResult> {
        const { baseUrl, market, username, password } = requireEmagConnection(context);
        const offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
        return { publicationStatus: mapEmagPublicationStatus(offer.status), externalUrl: emagOfferUrl(market, offer.part_number_key) ?? undefined,
            operationId: null, retryAfterMs: 0, error: null };
    }

    async getListingDetailsForSync(context: MarketplaceConnectionContext, externalId: string) {
        const connection = requireEmagConnection(context);
        const { baseUrl, username, password, market } = connection;
        const offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
        const details = await this.loadListingDetails(connection, offer);
        const available = offer.stock?.find(({ warehouse_id }) => warehouse_id === emagWarehouseId)?.value ?? offer.general_stock;
        return {
            details: { ...details, stock: available == null ? null : { available, unit: 'UNIT' } },
            draftError: getEmagDraftError(offer),
            contentLanguage: (offer.source_language ?? emagMarketLanguages[market]).slice(0, 2),
        };
    }

    async getListingPreview(context: MarketplaceConnectionContext, externalId: string) {
        const { baseUrl, username, password } = requireEmagConnection(context);
        const offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
        return mapEmagOfferPreview(offer, offer.sale_price == null ? null : {
            amount: offer.sale_price, currency: offer.currency ?? null, label: 'Cena netto',
        });
    }

    async getListingDetails(context: MarketplaceConnectionContext, externalId: string, translate = false): Promise<MarketplaceListingDetails> {
        const connection = requireEmagConnection(context);
        const { baseUrl, username, password } = connection;
        const offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
        return this.loadListingDetails(connection, offer, translate);
    }

    async getListingEditOptions(context: MarketplaceConnectionContext, externalId: string, managed = false) {
        const connection = requireEmagConnection(context);
        const { baseUrl, username, password } = connection;
        const offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId, AbortSignal.timeout(15_000));
        return loadEmagEditorOptions(connection, offer, managed);
    }

    async getListingEditFeatures(context: MarketplaceConnectionContext, externalId: string): Promise<EmagListingEditFeatures> {
        const { baseUrl, username, password, market } = requireEmagConnection(context);
        const offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId, AbortSignal.timeout(15_000));
        const access = getEmagDocumentationOfferData(offer, market);
        if (!access.data) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, access.error);
        const { category, incomplete } = offer.category_id && offer.characteristics != null
            ? await EmagOffersApiClient.getCategoryForEditing(baseUrl, username, password, offer.category_id)
            : { category: null, incomplete: false };
        const fields = getEmagCategoryParameters(offer, category);
        const source = market.toLowerCase();
        const contentLanguage = (offer.source_language ?? emagMarketLanguages[market]).slice(0, 2);
        const translations = await translateEmagParameterLabels([
            { source, labels: [...(category ? [category.name] : []), ...fields.map(({ name }) => name)] },
            { source: contentLanguage, labels: fields.flatMap(({ allowCustomValues, values }) => allowCustomValues ? values : []) },
            { source, labels: [
                ...fields.flatMap(({ allowCustomValues, values }) => allowCustomValues ? [] : values),
                ...fields.flatMap(({ dictionary }) => dictionary),
            ] },
        ]);
        const warnings = incomplete ? ['Nie udało się pobrać wszystkich wartości parametrów z eMAG.'] : [];
        if (!category) warnings.push('eMAG nie udostępnił definicji kategorii lub aktualnych wartości potrzebnych do edycji parametrów.');
        if (translations.incomplete) warnings.push(emagParameterTranslationWarning);
        return {
            version: getEmagDocumentationVersion(offer),
            categoryName: category ? translations.label(source, category.name) : null,
            parameters: fields.map((field) => ({
                ...field,
                name: translations.label(source, field.name),
                valueLabels: Object.fromEntries([...new Set([...field.dictionary, ...field.values])].map((value) =>
                    [value, translations.label(field.allowCustomValues ? contentLanguage : source, value)],
                )),
            })),
            warnings,
        };
    }

    async updateListing(context: MarketplaceConnectionContext, externalId: string, input: MarketplaceListingUpdate, sync?: ListingUpdateSync) {
        const connection = requireEmagConnection(context);
        const { baseUrl, username, password, market } = connection;
        let offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
        const parametersMatch = input.emag?.parameters?.every(({ id, tag, values }) => {
            const saved = offer.characteristics?.filter((item) => item.id === id && (item.tag ?? '') === (tag ?? ''));
            return saved && JSON.stringify(saved.map(({ value }) => value).sort()) === JSON.stringify([...values].sort());
        });
        if (sync?.confirmation?.channel === 'EMAG') {
            const { salePrice, vatId, documentation } = sync.confirmation;
            if ((input.emag || documentation) && offer.validation_status.some(({ value }) => [5, 6, 8, 10, 12].includes(value))) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'eMAG odrzucił zmianę dokumentacji produktu.');
            }
            if (salePrice !== undefined && offer.offer_validation_status.some(({ value }) => value === 2)) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'eMAG odrzucił cenę oferty.');
            }
            if (salePrice !== undefined && (offer.currency !== 'PLN' || offer.vat_id !== vatId)) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Po zapisie zmieniła się waluta lub stawka VAT oferty eMAG.');
            }
            if (((input.emag || documentation) && !hasApprovedEmagDocumentation(offer))
                || (input.emag?.parameters && !parametersMatch)
                || (documentation && !confirmsEmagDocumentation(offer, documentation))
                || (salePrice !== undefined && Number(offer.sale_price) !== salePrice)) {
                return sync.waitForConfirmation(sync.confirmation, 3_000);
            }
            return this.loadListingDetails(connection, offer);
        }
        let category: EmagOfferCategory | null = null;
        let incompleteDictionary = false;
        if (input.emag?.parameters && offer.category_id && !(sync && parametersMatch)) {
            const access = getEmagDocumentationOfferData(offer, market);
            if (!access.data) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, access.error);
            const parameterIds = new Set(input.emag.parameters.map(({ id }) => id));
            const result = await EmagOffersApiClient.getCategoryForEditing(baseUrl, username, password, offer.category_id, { parameterIds });
            category = result.category;
            incompleteDictionary = result.incomplete;
            offer = await EmagOffersApiClient.getOffer(baseUrl, username, password, externalId);
        }
        const vatRate = input.grossPrice !== undefined && offer.vat_id != null
            ? await EmagOffersApiClient.getVatRate(baseUrl, username, password, offer.vat_id)
            : null;
        if (sync && (input.emag || sync.content) && !hasApprovedEmagDocumentation(offer)) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Poczekaj na zatwierdzenie dokumentacji eMAG przed zmianą danych produktu.');
        }
        if (sync && input.grossPrice !== undefined && offer.currency !== 'PLN') {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Oferta eMAG nie jest rozliczana w PLN.');
        }
        const patch = buildEmagOfferPatch(offer, input, vatRate, market, Boolean(sync));
        const content = sync?.content;
        const changes = sync && parametersMatch ? undefined : input.emag;
        const documentation = content ? {
            version: changes?.version ?? getEmagDocumentationVersion(offer),
            parameters: changes?.parameters, contentInPolish: true,
            title: content.title, description: content.description?.html, gallery: content.images,
        } : changes;
        const product = documentation
            ? await buildEmagProductSave(offer, category, documentation, patch, market, incompleteDictionary, content)
            : null;
        if (sync && !product && !Object.keys(patch).length) return this.loadListingDetails(connection, offer);
        const pricing = sync && patch.sale_price !== undefined ? {
            sale_price: patch.sale_price, currency_type: patch.currency_type,
            min_sale_price: patch.sale_price, max_sale_price: new Prisma.Decimal(patch.sale_price).plus(0.01).toNumber(),
        } : null;
        if (product || pricing) {
            try {
                if (product) await EmagOffersApiClient.updateProduct(baseUrl, username, password, externalId, { ...product, ...pricing });
                else if (pricing) await EmagOffersApiClient.updateProduct(baseUrl, username, password, externalId, pricing);
            } catch (error) {
                if (!(error instanceof AppError) || error.statusCode !== 502) throw error;
                throw new AppError(error.name, error.statusCode,
                    `eMAG nie potwierdził zapisu. ${error.message} Sprawdź aktualną treść oraz warunki sprzedaży przed ponowieniem.`);
            }
        } else {
            await EmagOffersApiClient.updateOffer(baseUrl, username, password, externalId, patch);
        }

        if (sync) return sync.waitForConfirmation({
            channel: 'EMAG', salePrice: patch.sale_price, vatId: offer.vat_id,
            documentation: product ? {
                name: product.name, description: product.description, images: product.images, brand: product.brand,
            } : undefined,
        }, 3_000);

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

    private async loadListingDetails(
        { baseUrl, username, password, market }: EmagConnection, offer: EmagOfferDetails, translate = false,
    ): Promise<MarketplaceListingDetails> {
        let category: EmagOfferCategory | null = null;
        let vatRate: string | null = null;
        const messages: MarketplaceListingDetails['messages'] = [];
        const source = market.toLowerCase();
        const contentLanguage = (offer.source_language ?? emagMarketLanguages[market]).slice(0, 2);
        const [categories, vatRates, content] = await Promise.allSettled([
            offer.category_id ? EmagOffersApiClient.getCategory(baseUrl, username, password, offer.category_id) : Promise.resolve(null),
            offer.vat_id != null ? EmagOffersApiClient.getVatRate(baseUrl, username, password, offer.vat_id) : Promise.resolve(null),
            translate ? translateEmagContent({ title: offer.name ?? undefined, description: offer.description ?? undefined },
                contentLanguage, 'pl', AbortSignal.timeout(30_000)) : undefined,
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
        if (!translate) return mapEmagOfferDetails(offer, category, vatRate, messages);
        if (content.status === 'rejected') {
            if (!(content.reason instanceof AppError)) throw content.reason;
            messages.push({ type: 'warning', message: 'Nie udało się przetłumaczyć tytułu i opisu. Podgląd pokazuje treść w języku oferty.' });
        }
        const visibleIds = new Set(offer.characteristics?.map(({ id }) => id));
        const fields = category?.characteristics?.filter(({ id }) => visibleIds.has(id)) ?? [];
        const dictionaryIds = new Set(fields.filter(({ allow_new_value }) => allow_new_value !== true).map(({ id }) => id));
        const values = offer.characteristics ?? [];
        const translations = await translateEmagParameterLabels([
            { source, labels: [
                ...(category ? [category.name] : []),
                ...fields.map(({ name }) => name),
                ...values.filter(({ id }) => dictionaryIds.has(id)).map(({ value }) => value),
            ] },
            { source: contentLanguage, labels: values.filter(({ id }) => !dictionaryIds.has(id)).map(({ value }) => value) },
        ]);
        if (translations.incomplete) messages.push({ type: 'warning', message: emagParameterTranslationWarning });
        const displayOffer = {
            ...offer,
            name: content.status === 'fulfilled' ? content.value?.title ?? offer.name : offer.name,
            description: content.status === 'fulfilled' ? content.value?.description ?? offer.description : offer.description,
            characteristics: offer.characteristics?.map((field) => ({
                ...field, value: translations.label(dictionaryIds.has(field.id) ? source : contentLanguage, field.value),
            })),
        };
        const displayCategory = category && {
            ...category,
            name: translations.label(source, category.name),
            characteristics: fields.map((field) => ({ ...field, name: translations.label(source, field.name) })),
        };
        return mapEmagOfferDetails(displayOffer, displayCategory, vatRate, messages);
    }

    async getListings(context: MarketplaceConnectionContext, options: MarketplaceListingsPageOptions = {}): Promise<MarketplaceListingsPage> {
        const { baseUrl, market, username, password } = requireEmagConnection(context);
        const query = EmagOffersQuerySchema.parse(options);
        const page = await EmagOffersApiClient.getOffers(baseUrl, username, password, query);
        const nextOffset = query.offset + page.results.length;

        return {
            listings: page.results.map((offer) => ({
                externalId: offer.id,
                externalReference: offer.part_number ?? null,
                externalUrl: emagOfferUrl(market, offer.part_number_key),
                publicationStatus: mapEmagPublicationStatus(offer.status),
            })),
            totalCount: null,
            nextOffset: page.results.length === query.limit ? nextOffset : null,
        };
    }
}
