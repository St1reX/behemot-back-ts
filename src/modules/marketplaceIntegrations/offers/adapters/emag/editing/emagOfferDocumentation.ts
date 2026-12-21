import { createHash } from 'node:crypto';
import { AppError, ErrorNames } from '../../../../../../errors/errorHandler';
import { hasListingText, sanitizeListingHtml } from '../../../../../productListingTemplate/utils/rendering/listingHtml';
import type { EmagDocumentationUpdate, ManagedListingUpdate } from '../../../types/offers.request.types';
import type { EmagListingEditOptions, EmagListingParameter } from '../../../types/offers.response.types';
import { emagMarketLanguages, translateEmagContent } from '../emagOfferTranslations';
import { emagWarehouseId, type EmagOfferCategory, type EmagOfferDetails, type EmagOfferPatch, type EmagProductSave } from '../emagOffers.schema';
import { getEmagCurrencyType, getEmagOfferStock, type EmagMarket } from './emagOfferUpdate';

export function hasApprovedEmagDocumentation(offer: EmagOfferDetails) {
    return offer.validation_status.length > 0 && offer.validation_status.every(({ value }) => value === 9);
}

export function hasRejectedEmagDocumentation(offer: EmagOfferDetails) {
    return offer.validation_status.some(({ value }) => [5, 6, 8, 10, 12].includes(value));
}

export function getEmagDocumentationOfferData(offer: EmagOfferDetails, market: EmagMarket) {
    if (offer.ownership !== true) {
        return { error: 'eMAG nie potwierdził prawa sprzedawcy do aktualizacji dokumentacji produktu.' };
    }
    const salePrice = Number(offer.sale_price);
    const vatId = Number(offer.vat_id);
    const currencyType = getEmagCurrencyType(offer.currency, market);
    if (!(salePrice > 0) || !Number.isFinite(salePrice) || offer.vat_id == null || !Number.isSafeInteger(vatId)
        || currencyType === null) {
        return { error: 'Do zapisu dokumentacji eMAG potrzebna jest aktualna cena, waluta i identyfikator stawki VAT oferty.' };
    }
    const stock = getEmagOfferStock(offer);
    if (!stock.length || new Set(stock.map(({ warehouse_id }) => warehouse_id)).size !== stock.length
        || (offer.general_stock != null && offer.general_stock !== stock.reduce((total, { value }) => total + value, 0))) {
        return { error: 'Do zapisu dokumentacji eMAG potrzebne są aktualne stany poszczególnych magazynów. Brakuje ich w odpowiedzi eMAG albo ich suma różni się od łącznego stanu oferty.' };
    }
    return {
        data: {
            status: offer.status, sale_price: salePrice, currency_type: currencyType, vat_id: vatId,
            stock, source_language: offer.source_language ?? undefined,
        },
    };
}

export function getEmagDocumentationVersion(offer: EmagOfferDetails) {
    return createHash('sha256').update(JSON.stringify([
        offer.category_id, offer.source_language, offer.name, offer.description, offer.images, offer.characteristics,
        offer.validation_status.map(({ value }) => value),
    ])).digest('hex');
}

export function getEmagCategoryParameters(offer: Pick<EmagOfferDetails, 'characteristics' | 'family'>, category: EmagOfferCategory | null): EmagListingParameter[] {
    const currentValues = new Map<string, NonNullable<EmagOfferDetails['characteristics']>>();
    for (const entry of offer.characteristics ?? []) {
        const values = currentValues.get(entry.id) ?? [];
        values.push(entry);
        currentValues.set(entry.id, values);
    }
    const familyParameters = new Set(offer.family ? category?.family_types?.flatMap(({ characteristics }) =>
        (characteristics ?? []).map(({ characteristic_id }) => characteristic_id)) : []);

    return (category?.characteristics ?? []).flatMap((field) => {
        const current = currentValues.get(field.id) ?? [];
        const allowCustomValues = field.allow_new_value === true;
        const dictionary = [...new Set((field.values ?? []).filter((value) => value.trim().length > 0 && value.length <= 255))];
        const tags = current.length ? [...new Set(current.map(({ tag }) => tag || null))] : [null];
        const editable = offer.characteristics != null && Number(field.id) <= 65_535
            && !familyParameters.has(field.id) && (allowCustomValues || dictionary.length > 0);
        return tags.map((tag) => ({
            id: field.id,
            tag,
            name: field.name,
            required: field.is_mandatory === true,
            editable: editable && (tag ? tag.length <= 255 : !field.tags?.length),
            values: current.filter((entry) => (entry.tag || null) === tag).map(({ value }) => value),
            dictionary: editable && !allowCustomValues ? dictionary : [],
            allowCustomValues,
            multiple: field.type_id == null || ![1, 20, 60].includes(field.type_id),
            numeric: field.type_id === 1,
        }));
    });
}

export function getEmagDocumentationOptions(offer: EmagOfferDetails): NonNullable<EmagListingEditOptions['documentation']> {
    const images = offer.images == null ? null : [
        ...offer.images.filter(({ display_type }) => display_type === 1),
        ...offer.images.filter(({ display_type }) => display_type !== 1),
    ];
    return {
        version: getEmagDocumentationVersion(offer),
        title: offer.name ?? '',
        description: sanitizeListingHtml(offer.description ?? '', true, ['h1']),
        images: images && [...new Set(images.map(({ url }) => url))],
        canLoadParameters: Boolean(offer.category_id && offer.characteristics != null),
    };
}

export async function buildEmagProductSave(
    offer: EmagOfferDetails, category: EmagOfferCategory | null, input: EmagDocumentationUpdate, sales: EmagOfferPatch, market: EmagMarket,
    incompleteDictionary = false, content?: ManagedListingUpdate['content'],
): Promise<EmagProductSave | null> {
    const current = getEmagDocumentationOfferData(offer, market);
    if (!current.data) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, current.error);
    const options = getEmagDocumentationOptions(offer);
    if (input.version !== options.version) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Dokumentacja produktu zmieniła się w eMAG. Otwórz edytor ponownie.');
    }

    const { contentInPolish, gallery, parameters } = input;
    let { title, description } = input;
    const documentation: Partial<EmagProductSave> = {};
    if (content?.producer && content.producer !== offer.brand) documentation.brand = content.producer;
    if (contentInPolish && (title !== undefined || description !== undefined)) {
        const marketLanguage = emagMarketLanguages[market];
        const target = marketLanguage.slice(0, 2);
        const source = (offer.source_language ?? marketLanguage).slice(0, 2);
        const [edited, existing] = await Promise.all([
            translateEmagContent({ title, description }, 'pl', target),
            translateEmagContent({
                title: source !== target && title === undefined ? options.title || undefined : undefined,
                description: source !== target && description === undefined ? options.description || undefined : undefined,
            }, source, target),
        ]);
        title = edited.title ?? existing.title;
        description = edited.description ?? existing.description;
        if (offer.source_language !== marketLanguage) documentation.source_language = marketLanguage;
    }
    if ((title?.length ?? 0) > 255 || (description?.length ?? 0) > 1_000_000) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Po tłumaczeniu tytuł eMAG może mieć najwyżej 255 znaków, a opis 1 000 000 znaków.');
    }
    if (title !== undefined && title !== options.title) documentation.name = title;
    if (description !== undefined) {
        const html = sanitizeListingHtml(description, true, ['h1']);
        if (!hasListingText(html) && !/<img\b[^>]*\bsrc="/i.test(html)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Uzupełnij opis produktu eMAG.');
        }
        if (html !== options.description) documentation.description = html;
    }
    if (gallery) {
        if (!options.images || new Set(gallery).size !== gallery.length) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'eMAG musi udostępnić aktualną galerię. Każdy adres zdjęcia może wystąpić tylko raz.');
        }
        if (JSON.stringify(gallery) !== JSON.stringify(options.images)) {
            const roles = new Map(offer.images?.map(({ url, display_type }) => [url, display_type ?? 0]));
            documentation.images = gallery.map((url, index) => ({ url, display_type: index === 0 ? 1 : roles.get(url) === 0 ? 0 : 2 }));
            documentation.images_overwrite = 1;
        }
    }
    if (parameters) {
        const fields = new Map(getEmagCategoryParameters(offer, category).map((field) => [`${field.id}:${field.tag ?? ''}`, field]));
        const seen = new Set<string>();
        const changes = new Map<string, NonNullable<EmagProductSave['characteristics']>>();
        for (const { id, tag, values: submittedValues } of parameters) {
            const key = `${id}:${tag ?? ''}`;
            if (seen.has(key)) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Każdy parametr eMAG z danym oznaczeniem można przekazać tylko raz.');
            }
            seen.add(key);
            const field = fields.get(key);
            if (!field?.editable) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Co najmniej jeden parametr eMAG jest niedostępny do edycji w tej kategorii.');
            }
            const values = field.allowCustomValues ? submittedValues.map((value) => value.trim()) : submittedValues;
            if (!field.allowCustomValues && values.some((value) => !field.dictionary.includes(value) && !field.values.includes(value))) {
                if (incompleteDictionary) {
                    throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502,
                        `Nie udało się potwierdzić wartości parametru „${field.name}”. eMAG udostępnił tylko część słownika.`);
                }
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, `Podaj dozwolone wartości parametru „${field.name}”.`);
            }
            if ((!field.multiple && values.length !== 1) || new Set(values).size !== values.length) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, `Podaj różne, dozwolone wartości parametru „${field.name}”.`);
            }
            if (JSON.stringify([...values].sort()) !== JSON.stringify([...field.values].sort())) {
                changes.set(key, values.map((value) => ({ id: Number(id), tag, value })));
            }
        }
        if (changes.size > 0) {
            const unchanged = (offer.characteristics ?? []).filter(({ id, tag }) => !changes.has(`${id}:${tag ?? ''}`)).map(({ id, value, tag }) =>
                ({ id: Number(id), value, tag: tag || undefined }));
            if (unchanged.some(({ id, value, tag }) => id > 65_535 || value.length < 1 || value.length > 255 || (tag && tag.length > 255))) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Istniejące wartości parametrów eMAG nie mieszczą się w formacie zapisu dokumentacji.');
            }
            documentation.characteristics = [...unchanged, ...[...changes.values()].flat()];
        }
    }
    if (Object.keys(documentation).length === 0) {
        if (content || Object.keys(sales).length > 0) return null;
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Przekazane wartości są już zapisane w ofercie eMAG.');
    }
    const updatedStock = sales.stock?.[0];
    return {
        ...current.data,
        ...documentation,
        sale_price: sales.sale_price ?? current.data.sale_price,
        handling_time: offer.handling_time?.length ? offer.handling_time : [{ warehouse_id: emagWarehouseId, value: 0 }],
        stock: updatedStock ? current.data.stock.map((entry) => entry.warehouse_id === updatedStock.warehouse_id ? updatedStock : entry) : current.data.stock,
    };
}

export function confirmsEmagDocumentation(offer: EmagOfferDetails, product: Partial<EmagProductSave>) {
    if (product.brand !== undefined && offer.brand !== product.brand) return false;
    if (product.name !== undefined && offer.name !== product.name) return false;
    if (product.description !== undefined && sanitizeListingHtml(offer.description ?? '', true, ['h1']) !== product.description) return false;
    if (product.images) {
        const currentImages = offer.images;
        if (currentImages?.length !== product.images.length || !product.images.every(({ url, display_type }) =>
            currentImages.some((image) => image.url === url && (image.display_type ?? 0) === display_type))) return false;
    }
    if (product.characteristics) {
        const compare = (values: { id: string | number; value: string; tag?: string | null }[]) =>
            values.map(({ id, value, tag }) => JSON.stringify([String(id), value, tag || null])).sort();
        return JSON.stringify(compare(offer.characteristics ?? [])) === JSON.stringify(compare(product.characteristics));
    }
    return true;
}
