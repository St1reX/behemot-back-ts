import { isDeepStrictEqual } from 'node:util';
import sanitizeHtml from 'sanitize-html';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import type { ManagedListingUpdate } from '../types/offers.request.types';
import type { MarketplaceListingDetails } from '../types/offers.response.types';
import type { MarketplaceListingSnapshot } from '../mappers/marketplaceListingSnapshot';
import { mapProductListingContent } from '../../../productListingTemplate/mappers/productListingContentMapper';
import { hasListingText, sanitizeListingHtml } from '../../../productListingTemplate/utils/rendering/listingHtml';
import type { ProductRepository } from '../../../product/repositories/productRepository';
import type { ProductRecord } from '../../../product/types/product.types';

type Product = Awaited<ReturnType<typeof ProductRepository.findAll>>[number];
type Listing = Product['externalListings'][number];

export function expectedListingState(product: Product, listing: Listing, includePhotos = false) {
    const fitmentId = listing.fitments[0]?.productFitmentId;
    const productFitments = fitmentId
        ? product.productFitments.filter(({ id }) => id === fitmentId).map((fitment) => ({ ...fitment, isPrimary: true }))
        : product.productFitments;
    const content = mapProductListingContent({ ...product, productFitments });
    const withPhotos = (listing.integration.channel === 'ALLEGRO' || listing.integration.channel === 'ERLI')
        && (product.includePhotosInDescription ?? includePhotos);

    return {
        ...content,
        sku: product.sku,
        reference: listing.integration.channel === 'ALLEGRO' ? `BHM-${listing.id}`
            : listing.integration.channel === 'EMAG' ? product.sku.replace(/[\s,;]/g, '') : product.sku,
        ean: product.ean,
        grossPrice: product.price?.toString() ?? null,
        quantity: product.quantity,
        producer: product.producer?.name,
        weight: product.weight?.toString() ?? null,
        images: product.imagesUrls,
        descriptionImages: withPhotos ? [...new Set([...product.descriptionImagesUrls, ...product.imagesUrls])] : [],
    };
}

export function listingContentChanges(before: Product, after: Product, listing: Listing) {
    const previous = expectedListingState(before, listing);
    const current = expectedListingState(after, listing);
    const content: NonNullable<ManagedListingUpdate['content']> = {};
    if (previous.title !== current.title || previous.description !== current.description
        || previous.listingContentError !== current.listingContentError) {
        if (!current.title || !current.description || current.listingContentError) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422,
                current.listingContentError ?? 'Szablon musi wygenerować tytuł i opis dla każdego dopasowania.');
        }
        if (previous.title !== current.title) content.title = current.title;
    }
    const descriptionImagesChanged = !isDeepStrictEqual(previous.descriptionImages, current.descriptionImages);
    if (previous.description !== current.description || descriptionImagesChanged) {
        if (!current.description) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Uzupełnij opis oferty.');
        content.description = { html: current.description, images: current.descriptionImages };
    }
    if (!isDeepStrictEqual(previous.images, current.images) || (listing.integration.channel === 'ERLI' && descriptionImagesChanged)) {
        if (!current.images.length) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Zostaw co najmniej jedno zdjęcie produktu.');
        content.images = current.images;
    }
    if (listing.integration.channel === 'ERLI' && previous.weight !== current.weight && current.weight !== null) {
        content.weight = Number(current.weight);
    }
    if (listing.integration.channel === 'EMAG' && previous.producer !== current.producer) content.producer = current.producer;
    return Object.keys(content).length ? content : undefined;
}

interface ListingObservation {
    listing: ProductRecord['externalListings'][number];
    details: MarketplaceListingDetails;
    externalUrl?: string | null;
    snapshot: MarketplaceListingSnapshot;
    contentLanguage?: string;
    verifyDraft?: boolean;
}

const fieldLabels = {
    sku: 'SKU / sygnatura',
    title: 'Tytuł',
    description: 'Opis',
    summary: 'Skrót opisu',
    price: 'Cena brutto',
    currency: 'Waluta',
    quantity: 'Stan magazynowy',
    ean: 'EAN',
    category: 'Kategoria oferty',
    images: 'Zdjęcia',
    parameters: 'Parametry kategorii',
} satisfies Record<keyof MarketplaceListingSnapshot, string>;

function listingHtml(sections: MarketplaceListingDetails['description'] | null) {
    const html = sanitizeListingHtml((sections ?? []).flatMap(({ items }) =>
        items.flatMap((item) => item.type === 'TEXT' ? [item.content] : []),
    ).join('\n'), false, ['h1']);
    return hasListingText(html) ? html : null;
}

function comparableText(html: string | null) {
    if (html === null) return null;
    return sanitizeHtml(html.replace(/<\/(?:p|li|h[1-3]|blockquote)>|<br\s*\/?>/gi, '$& '), {
        allowedTags: [], allowedAttributes: {},
    }).replace(/&nbsp;|\s+/gu, ' ').trim().normalize('NFC');
}

export function compareManagedListing(product: Product, observation: ListingObservation) {
    const { listing, snapshot, details, externalUrl } = observation;
    const differences: { field: string; before: string | null; after: string | null }[] = [];
    const compare = (field: string, before: string | null, after: string | null) => {
        if (before !== after) differences.push({ field, before, after });
    };

    if (details.publicationStatus !== 'UNKNOWN') compare('Status publikacji', listing.publicationStatus, details.publicationStatus);
    if (externalUrl) compare('Adres oferty', listing.externalUrl, externalUrl);

    const baseline = listing.marketplaceSnapshot;
    const saved = baseline && typeof baseline === 'object' && !Array.isArray(baseline) ? baseline : {};
    const flags = saved.confirmedFields;
    const confirmedFields = flags && typeof flags === 'object' && !Array.isArray(flags) ? flags : {};
    const managed = !product.isLegacy;
    const state = expectedListingState(product, listing);
    const local: Partial<MarketplaceListingSnapshot> = {
        sku: !managed && listing.integration.channel === 'ALLEGRO' && listing.lastSyncedContentVersion === null ? state.sku : state.reference,
        price: snapshot.currency === 'PLN' || observation.verifyDraft ? state.grossPrice : null,
        quantity: state.quantity === null ? null : String(state.quantity),
        ean: state.ean,
    };
    if ((observation.contentLanguage === undefined || observation.contentLanguage === 'pl') && listing.fitments.length <= 1) {
        local.title = state.title;
        local.description = state.description;
        local.summary = state.summary;
    }

    for (const [field, label] of Object.entries(fieldLabels) as [keyof MarketplaceListingSnapshot, string][]) {
        const previous = saved[field];
        const actual = snapshot[field];
        const expected = local[field];
        const stored = typeof previous === 'string' || previous === null;
        // Imported offers retain per-account overrides. Managed offers follow the current product.
        if (!managed && stored && previous !== actual) {
            compare(label, previous, actual);
            continue;
        }
        const required = observation.verifyDraft && (field === 'price' || field === 'sku' || field === 'quantity');
        const text = field === 'description' || field === 'summary';
        const observed = text ? listingHtml(details[field]) : actual;
        if (!expected || (!managed && confirmedFields[field] === true) || (observed === null && !required)) {
            if (stored) compare(label, previous, actual);
            continue;
        }
        if (field === 'price' && snapshot.currency !== 'PLN') {
            compare(label, expected, null);
        } else if (text) {
            if (comparableText(expected) !== comparableText(observed)) compare(label, expected, observed);
        } else if (field === 'title') {
            if (expected.trim().normalize('NFC') !== observed?.trim().normalize('NFC')) compare(label, expected, observed);
        } else {
            compare(label, expected, observed);
        }
    }
    return differences;
}
