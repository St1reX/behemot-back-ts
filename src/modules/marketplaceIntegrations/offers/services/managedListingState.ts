import { isDeepStrictEqual } from 'node:util';
import sanitizeHtml from 'sanitize-html';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { getAllegroOfferReference } from '../../providers/allegro/allegro.identifiers';
import { normalizeEmagPartNumber } from '../../providers/emag/emag.identifiers';
import type { ManagedListingUpdate } from '../types/offers.request.types';
import type { MarketplaceListingDetails } from '../types/offers.response.types';
import { Prisma } from '@prisma/client';
import { mapProductListingContent } from '../../../productListingTemplate/mappers/productListingContentMapper';
import { hasListingText, sanitizeListingHtml } from '../../../productListingTemplate/utils/rendering/listingHtml';
import type { ProductRepository } from '../../../product/repositories/productRepository';

type Product = Awaited<ReturnType<typeof ProductRepository.findAll>>[number];
type Listing = Product['externalListings'][number];

export function expectedListingState(product: Product, listing: Listing) {
    const fitmentId = listing.fitments[0]?.productFitmentId;
    const productFitments = fitmentId
        ? product.productFitments.filter(({ id }) => id === fitmentId).map((fitment) => ({ ...fitment, isPrimary: true }))
        : product.productFitments;
    const content = mapProductListingContent({ ...product, productFitments });
    const withPhotos = (listing.integration.channel === 'ALLEGRO' || listing.integration.channel === 'ERLI')
        && product.includePhotosInDescription === true;

    return {
        ...content,
        sku: product.sku,
        reference: listing.integration.channel === 'ALLEGRO' ? getAllegroOfferReference(listing.id)
            : listing.integration.channel === 'EMAG' ? normalizeEmagPartNumber(product.sku) : product.sku,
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
    listing: Listing;
    details: MarketplaceListingDetails;
    externalUrl?: string | null;
    expectedCategory?: string;
    contentLanguage?: string;
    verifyDraft?: boolean;
}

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
    const { listing, details, externalUrl } = observation;
    const differences: { field: string; before: string | null; after: string | null }[] = [];
    const compare = (field: string, before: string | null, after: string | null) => {
        if (before !== after) differences.push({ field, before, after });
    };

    if (details.publicationStatus !== 'UNKNOWN') compare('Status publikacji', listing.publicationStatus, details.publicationStatus);
    if (externalUrl) compare('Adres oferty', listing.externalUrl, externalUrl);

    const state = expectedListingState(product, listing);
    const ean = details.informationGroups.flatMap(({ fields }) => fields).find(({ label }) => label === 'EAN')?.value
        ?? details.parameterGroups.flatMap(({ parameters }) => parameters).find(({ name }) => /^(ean|gtin)(\s|$)/i.test(name))?.values.join(', ')
        ?? null;
    const price = details.price ? new Prisma.Decimal(details.price.amount).toString() : null;
    const quantity = details.stock?.unit === 'UNIT' ? String(details.stock.available) : null;
    if (observation.verifyDraft || details.externalReference !== null) {
        compare('SKU / sygnatura', state.reference, details.externalReference);
    }
    if (state.grossPrice && (observation.verifyDraft || (price && details.price?.currency === 'PLN'))) {
        compare('Cena brutto', state.grossPrice, details.price?.currency === 'PLN' ? price : null);
    }
    if (state.quantity !== null && (observation.verifyDraft || quantity !== null)) {
        compare('Stan magazynowy', String(state.quantity), quantity);
    }
    if (state.ean && ean !== null) compare('EAN', state.ean, ean);
    if (observation.expectedCategory) compare('Kategoria oferty', observation.expectedCategory, details.category?.id ?? null);
    if ((observation.contentLanguage === undefined || observation.contentLanguage === 'pl') && listing.fitments.length <= 1) {
        if (state.title && details.title && state.title.trim().normalize('NFC') !== details.title.trim().normalize('NFC')) {
            compare('Tytuł', state.title, details.title);
        }
        for (const field of ['description', 'summary'] as const) {
            const expected = state[field];
            const observed = listingHtml(details[field] ?? null);
            if (expected && observed && comparableText(expected) !== comparableText(observed)) {
                compare(field === 'description' ? 'Opis' : 'Skrót opisu', expected, observed);
            }
        }
    }
    return differences;
}
