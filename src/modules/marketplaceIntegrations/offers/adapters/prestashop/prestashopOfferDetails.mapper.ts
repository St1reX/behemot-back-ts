import { sanitizeListingHtml } from '../../../../productListingTemplate/utils/rendering/listingHtml';
import type { MarketplaceListingDetails } from '../../types/offers.types';
import type { PrestashopLocalizedText, PrestashopOfferDetails } from './prestashopOffers.schema';

export function getPrestashopTranslation(value: PrestashopLocalizedText | null | undefined, languageId?: string): string {
    if (typeof value === 'string') return value;
    return value?.find((translation) => translation.id === languageId)?.value ?? '';
}

export function mapPrestashopOfferDetails(product: PrestashopOfferDetails, baseUrl: string, context: {
    languageId?: string;
    categoryName: string | null;
    quantity: number | null;
    featureNames: Map<string, string>;
    featureValues: Map<string, string>;
    messages: MarketplaceListingDetails['messages'];
}): MarketplaceListingDetails {
    const text = (value: PrestashopLocalizedText | null | undefined) => getPrestashopTranslation(value, context.languageId);
    const summary = text(product.description_short);
    const description = text(product.description);
    const parameters = (product.associations?.product_features ?? []).map((feature) => ({
        name: context.featureNames.get(feature.id) || `Cecha #${feature.id}`,
        values: [context.featureValues.get(feature.id_feature_value) || `Wartość #${feature.id_feature_value}`],
    }));
    const fields = [
        { label: 'EAN', value: product.ean13 ?? '' },
        { label: 'Producent', value: product.manufacturer_name ?? '' },
        { label: 'Język podglądu (ID PrestaShop)', value: context.languageId ?? '' },
        { label: 'Liczba wariantów', value: String(product.associations?.combinations?.length ?? 0) },
    ].filter((field) => field.value !== '');

    return {
        externalId: product.id,
        title: text(product.name),
        externalReference: product.reference ?? null,
        publicationStatus: product.active && product.state ? 'ACTIVE' : 'INACTIVE',
        category: product.id_category_default !== '0' ? { id: product.id_category_default, name: context.categoryName } : null,
        // The product resource exposes the base price without tax, reductions or a currency code.
        price: { amount: product.price, currency: null, label: 'Cena bazowa netto' },
        stock: context.quantity === null ? null : { available: context.quantity, unit: 'UNIT' },
        images: (product.associations?.images ?? []).map((image) => new URL(`../img/p/${image.id.split('').join('/')}/${image.id}.jpg`, baseUrl).toString()),
        summary: summary.trim() ? [{ items: [{ type: 'TEXT', content: sanitizeListingHtml(summary, true) }] }] : [],
        description: description.trim() ? [{ items: [{ type: 'TEXT', content: sanitizeListingHtml(description, true) }] }] : [],
        parameterGroups: parameters.length > 0 ? [{ title: 'Cechy produktu', parameters }] : [],
        informationGroups: fields.length > 0 ? [{ title: 'Dane PrestaShop', fields }] : [],
        messages: [
            ...context.messages,
            { type: 'warning', message: 'Cena bazowa netto jest podana w walucie sklepu, bez podatku i rabatów. Nie jest końcową ceną zakupu.' },
            ...(product.associations?.combinations?.length ? [{ type: 'warning' as const, message: 'Podgląd dotyczy produktu głównego. Poszczególne warianty mogą mieć inne ceny i stany.' }] : []),
        ],
    };
}
