import type { ListingPublicationStatus } from '@prisma/client';
import { sanitizeListingHtml } from '../../../../productListingTemplate/utils/rendering/listingHtml';
import type { ErliListingEditOptions, MarketplaceListingDetails, MarketplaceListingPreview } from '../../types/offers.response.types';
import { getErliGalleryVersion, getErliLockedFields } from './editing/erliOfferUpdate';
import { getErliOfferCategory } from './editing/erliOfferParameters';
import type { ErliOfferDetails } from './erliOffers.schema';

const buyableProblemLabels: Record<string, string> = {
    delivery: 'brak dostępnej dostawy', stock: 'brak dostępnego towaru', active: 'produkt nieaktywny',
    category: 'nieprawidłowa lub brakująca kategoria', image: 'brak poprawnego zdjęcia',
    'shop-activity': 'sklep nieaktywny', shopKyc: 'nieukończona weryfikacja sklepu',
    missingPrice: 'brak ceny', minPrice: 'cena poniżej minimum', maxPrice: 'cena powyżej maksimum',
    terms: 'brak wymaganych warunków sprzedaży', blocked: 'produkt zablokowany',
    condition: 'nieprawidłowy stan produktu', archived: 'produkt zarchiwizowany',
    translations: 'brak wymaganych tłumaczeń', name: 'nieprawidłowa nazwa produktu',
    missingTaxRate: 'brak stawki podatku', marketInactive: 'rynek nieaktywny', imageRestriction: 'ograniczenie dotyczące zdjęć',
};

export function mapErliPublicationStatus(offer: Pick<ErliOfferDetails, 'archived' | 'status'>): ListingPublicationStatus {
    if (offer.archived) return 'ENDED';
    if (offer.status === 'active') return 'ACTIVE';
    if (offer.status === 'inactive') return 'INACTIVE';
    return 'UNKNOWN';
}

export function mapErliOfferPreview(offer: ErliOfferDetails): MarketplaceListingPreview {
    // Prefer copies available on ERLI; mixing these with source URLs repeats imported photos.
    const erliImages = offer.images.flatMap((image) => {
        const url = image.internalUrl || (new URL(image.url).hostname === 'i.erli.pl' ? image.url : null);
        return url ? [{ ...image, internalUrl: url }] : [];
    });
    const galleryImages = erliImages.length > 0 ? erliImages : offer.images;
    const seenImageUrls = new Set<string>();
    const images: string[] = [];
    for (const image of galleryImages) {
        const urls = [image.internalUrl, image.url, image.originalExternalUrl].filter((url): url is string => Boolean(url));
        const isDuplicate = urls.some((url) => seenImageUrls.has(url));
        for (const url of urls) seenImageUrls.add(url);
        if (!isDuplicate) images.push(image.internalUrl || image.url);
    }

    return {
        title: offer.name,
        externalReference: offer.sku ?? null,
        publicationStatus: mapErliPublicationStatus(offer),
        price: offer.price === null ? null : { amount: (offer.price / 100).toFixed(2), currency: offer.currency },
        stock: { available: offer.stock, unit: 'UNIT' },
        images,
    };
}

export function mapErliOfferDetails(offer: ErliOfferDetails): MarketplaceListingDetails {
    const category = getErliOfferCategory(offer);
    const parameters = offer.attributes.map((attribute) => ({
        name: attribute.name,
        values: (Array.isArray(attribute.values) ? attribute.values.map(String) : [`${attribute.values.from} – ${attribute.values.to}`])
            .map((value) => attribute.unit ? `${value} ${attribute.unit}` : value),
    }));
    const fields = [
        { label: 'EAN', value: offer.ean ?? '' },
        { label: 'Kategorie ERLI', value: offer.categories.map((path) => path.map((item) => item.name).join(' → ')).join('\n') },
        { label: 'Czas przygotowania wysyłki', value: offer.dispatchTime ? `${offer.dispatchTime.period} ${{ hour: 'godz.', day: 'dni roboczych', month: 'mies.' }[offer.dispatchTime.unit ?? 'day']}` : '' },
    ].filter((field) => field.value !== '');
    const sections = offer.description?.sections ?? [];
    return {
        ...mapErliOfferPreview(offer),
        externalId: offer.externalId,
        category: category ? { id: category.id, name: category.name } : null,
        summary: null,
        description: sections.length > 0 ? sections.map((section) => ({
            items: section.items.map((item) => item.type === 'TEXT' ? { ...item, content: sanitizeListingHtml(item.content, false, ['h1']) } : item),
        })) : offer.externalDescription ? [{ items: [{ type: 'TEXT', content: sanitizeListingHtml(offer.externalDescription, true, ['h1']) }] }] : [],
        parameterGroups: parameters.length > 0 ? [{ title: 'Parametry produktu', parameters }] : [],
        informationGroups: fields.length > 0 ? [{ title: 'Dane ERLI', fields }] : [],
        messages: offer.buyableProblems
            .filter((problem) => problem !== 'active' || offer.status === 'active')
            .map((problem) => ({ type: 'warning', message: `ERLI zgłasza ograniczenie zakupu: ${buyableProblemLabels[problem] ?? problem}.` })),
    };
}

export function mapErliListingEditOptions(
    offer: ErliOfferDetails,
    categoryParameters: ErliListingEditOptions['categoryParameters'],
    parameterWarning: ErliListingEditOptions['parameterWarning'],
): ErliListingEditOptions {
    const details = mapErliOfferDetails(offer);
    const images = new Map(offer.images.map(({ url, internalUrl }) => [url, { url, previewUrl: internalUrl || url }]));
    return {
        title: offer.name,
        reference: offer.sku ?? '',
        price: details.price,
        quantity: offer.stock,
        description: !offer.description?.sections.length && offer.externalDescription
            ? sanitizeListingHtml(offer.externalDescription, true, ['h1'])
            : details.description,
        images: [...images.values()],
        galleryVersion: getErliGalleryVersion(offer.images),
        lockedFields: getErliLockedFields(offer),
        archived: Boolean(offer.archived),
        categoryParameters,
        parameterWarning,
    };
}
