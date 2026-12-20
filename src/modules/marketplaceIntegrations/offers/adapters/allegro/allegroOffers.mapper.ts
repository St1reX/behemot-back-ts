import { createHash } from 'node:crypto';
import { sanitizeListingHtml } from '../../../../productListingTemplate/utils/rendering/listingHtml';
import type { MarketplaceListingDetails, MarketplaceListingImages, MarketplaceListingPreview } from '../../types/offers.response.types';
import type { AllegroCatalogProduct, AllegroOfferDetails } from './allegroOffers.schema';

export function allegroOfferUrl(id: string, status: AllegroOfferDetails['publication']['status']) {
    return status === 'ACTIVE' || status === 'ENDED' ? `https://allegro.pl/oferta/${encodeURIComponent(id)}` : null;
}

export function mapAllegroOfferPreview(offer: AllegroOfferDetails): MarketplaceListingPreview {
    return {
        title: offer.name,
        externalReference: offer.external?.id ?? null,
        publicationStatus: offer.publication.status,
        price: offer.sellingMode?.price ?? null,
        stock: offer.stock ?? null,
        images: offer.images ?? [],
    };
}

export function mapAllegroOfferDetails(offer: AllegroOfferDetails, categoryName: string): MarketplaceListingDetails {
    const products = offer.productSet ?? [];
    const mapParameters = (parameters: NonNullable<AllegroOfferDetails['parameters']>) => parameters.map((parameter) => ({
        name: parameter.name,
        values: parameter.rangeValue
            ? [`${parameter.rangeValue.from} – ${parameter.rangeValue.to}`]
            : parameter.values?.length ? parameter.values : parameter.valuesIds ?? [],
    }));

    return {
        ...mapAllegroOfferPreview(offer),
        externalId: offer.id,
        category: { id: offer.category.id, name: categoryName },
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
        informationGroups: products.map((item, index) => ({
            title: products.length > 1 ? `Produkt katalogowy ${index + 1}` : 'Produkt katalogowy',
            fields: [
                { label: 'ID produktu Allegro', value: item.product.id ?? '' },
                { label: 'Liczba w zestawie', value: item.quantity ? String(item.quantity.value) : '' },
                { label: 'ID producenta odpowiedzialnego', value: item.responsibleProducer?.id ?? '' },
                { label: 'ID osoby odpowiedzialnej', value: item.responsiblePerson?.id ?? '' },
            ].filter((field) => field.value !== ''),
        })).filter((group) => group.fields.length > 0),
        messages: [
            ...(offer.validation?.errors ?? []).map((error) => ({ type: 'error' as const, message: error.userMessage ?? error.code })),
            ...(offer.validation?.warnings ?? []).map((warning) => ({ type: 'warning' as const, message: warning.userMessage ?? warning.code })),
        ],
    };
}

export function mapAllegroCatalogCategories(product: AllegroCatalogProduct) {
    return [product.category, ...(product.category.similar ?? [])].map(({ id, path }) => ({
        id, name: path?.at(-1)?.name ?? null,
    }));
}

export function mapAllegroListingImages(offer: AllegroOfferDetails): MarketplaceListingImages {
    const images = [...new Set(offer.images ?? [])].map((url) => ({
        id: createHash('sha256').update(url).digest('hex'),
        url,
    }));
    return { images, coverImageId: images[0]?.id ?? null };
}
