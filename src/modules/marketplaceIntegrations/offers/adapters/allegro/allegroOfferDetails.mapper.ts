import { sanitizeListingHtml } from '../../../../productListingTemplate/utils/rendering/listingHtml';
import type { MarketplaceListingDetails } from '../../types/offers.types';
import type { AllegroOfferDetails } from './allegroOffers.schema';

export function mapAllegroOfferDetails(offer: AllegroOfferDetails, categoryName: string): MarketplaceListingDetails {
    const products = offer.productSet ?? [];
    const mapParameters = (parameters: NonNullable<AllegroOfferDetails['parameters']>) => parameters.map((parameter) => ({
        name: parameter.name,
        values: parameter.rangeValue
            ? [`${parameter.rangeValue.from} – ${parameter.rangeValue.to}`]
            : parameter.values?.length ? parameter.values : parameter.valuesIds ?? [],
    }));
    const compatibility = (offer.compatibilityList?.items ?? []).flatMap((item) => item.text ? [{ label: 'Pojazd', value: item.text }] : []);

    return {
        externalId: offer.id,
        title: offer.name,
        externalReference: offer.external?.id ?? null,
        publicationStatus: offer.publication.status,
        category: { id: offer.category.id, name: categoryName },
        price: offer.sellingMode?.price ?? null,
        stock: offer.stock ?? null,
        images: offer.images ?? [],
        summary: null,
        description: (offer.description?.sections ?? []).map((section) => ({
            items: section.items.map((item) => item.type === 'TEXT' ? { ...item, content: sanitizeListingHtml(item.content, false, ['h1']) } : item),
        })),
        parameterGroups: [
            ...products.map((item, index) => ({
                title: products.length > 1 ? `Parametry produktu ${index + 1}` : 'Parametry produktu',
                parameters: mapParameters(item.product.parameters ?? []),
            })),
            { title: 'Parametry oferty', parameters: mapParameters(offer.parameters ?? []) },
        ].filter((group) => group.parameters.length > 0),
        informationGroups: [
            ...products.map((item, index) => ({
                title: products.length > 1 ? `Produkt katalogowy ${index + 1}` : 'Produkt katalogowy',
                fields: [
                    { label: 'ID produktu Allegro', value: item.product.id ?? '' },
                    { label: 'Liczba w zestawie', value: item.quantity ? String(item.quantity.value) : '' },
                    { label: 'ID producenta odpowiedzialnego', value: item.responsibleProducer?.id ?? '' },
                    { label: 'ID osoby odpowiedzialnej', value: item.responsiblePerson?.id ?? '' },
                    { label: 'Informacje o bezpieczeństwie', value: item.safetyInformation?.description ?? '' },
                ].filter((field) => field.value !== ''),
            })),
            { title: 'Pasuje do', fields: compatibility },
        ].filter((group) => group.fields.length > 0),
        messages: [
            ...(offer.validation?.errors ?? []).map((error) => ({ type: 'error' as const, message: error.userMessage ?? error.code })),
            ...(offer.validation?.warnings ?? []).map((warning) => ({ type: 'warning' as const, message: warning.userMessage ?? warning.code })),
        ],
    };
}
