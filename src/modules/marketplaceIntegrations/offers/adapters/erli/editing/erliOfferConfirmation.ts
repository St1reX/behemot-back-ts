import { isDeepStrictEqual } from 'node:util';
import { sanitizeListingHtml } from '../../../../../productListingTemplate/utils/rendering/listingHtml';
import type { ErliParameterUpdate } from '../../../types/offers.request.types';
import { ErliExternalAttributesSchema, type ErliExternalAttribute, type ErliOfferDetails } from '../erliOffers.schema';
import { getErliOfferCategory } from './erliOfferParameters';
import type { ErliOfferPatch } from './erliOfferUpdate';

function normalizeHeadings(html: string) {
    return html.replace(/<(\/?)h[123]>/g, '<$1h2>');
}

function normalizeDescriptionText(content: string) {
    return normalizeHeadings(sanitizeListingHtml(content, false, ['h1'])).replace(/<(\/?)strong>/g, '<$1b>').trim();
}

function matchesImage(image: ErliOfferDetails['images'][number], url: string) {
    return image.url === url || image.originalExternalUrl === url || image.internalUrl === url;
}

function matchesGallery(offer: ErliOfferDetails, images: NonNullable<ErliOfferPatch['images']>) {
    const urls = new Set(images.map(({ url }) => url));
    const actualOrder = new Set<string>();
    for (const image of offer.images) {
        const url = urls.has(image.url) ? image.url : images.find((entry) => matchesImage(image, entry.url))?.url;
        if (url === undefined) return false;
        actualOrder.add(url);
    }
    return isDeepStrictEqual([...actualOrder], [...urls]);
}

function matchesDescription(offer: ErliOfferDetails, description: NonNullable<ErliOfferPatch['description']>) {
    const sections = offer.description?.sections ?? [];
    if (typeof description === 'string') {
        return description.length === 0
            ? sections.length === 0 && !offer.externalDescription?.trim()
            : normalizeHeadings(sanitizeListingHtml(offer.externalDescription ?? '', true, ['h1'])).trim() === normalizeHeadings(description).trim();
    }
    if (description.sections.length !== sections.length) return false;
    if (sections.length === 0) return !offer.externalDescription?.trim();
    return description.sections.every(({ items }, sectionIndex) => {
        const actualItems = sections[sectionIndex].items;
        return items.length === actualItems.length && items.every((expected, index) => {
            const actual = actualItems[index];
            if (expected.type === 'TEXT' && actual.type === 'TEXT') {
                return normalizeDescriptionText(expected.content) === normalizeDescriptionText(actual.content);
            }
            return expected.type === 'IMAGE' && actual.type === 'IMAGE' && (actual.url === expected.url
                || offer.images.some((image) => matchesImage(image, actual.url) && matchesImage(image, expected.url)));
        });
    });
}

function matchesParameter(saved: ErliExternalAttribute, expected: ErliExternalAttribute) {
    if (saved.type !== expected.type) return false;
    if (saved.type === 'dictionary' && expected.type === 'dictionary') {
        return isDeepStrictEqual(saved.values.map(({ id }) => id).sort(), expected.values.map(({ id }) => id).sort());
    }
    if (saved.type === 'range' || expected.type === 'range') return isDeepStrictEqual(saved.values, expected.values);
    return isDeepStrictEqual([...saved.values].sort(), [...expected.values].sort());
}

export function getErliConfirmationError(
    offer: ErliOfferDetails, patch: ErliOfferPatch, parameters?: ErliParameterUpdate, parameterNames?: Record<string, string>,
) {
    const fields: string[] = [];
    if (patch.weight !== undefined && offer.weight !== patch.weight) fields.push('waga');
    if (patch.name !== undefined && offer.name !== patch.name) fields.push('tytuł');
    if (patch.sku !== undefined && (offer.sku ?? '') !== patch.sku) fields.push('SKU');
    if (patch.price !== undefined && offer.price !== patch.price) fields.push('cena');
    if (patch.stock !== undefined && offer.stock !== patch.stock) fields.push('stan magazynowy');
    if (patch.images && !matchesGallery(offer, patch.images)) fields.push('galeria');
    if (patch.description !== undefined && !matchesDescription(offer, patch.description)) fields.push('opis');
    if (parameters) {
        if (getErliOfferCategory(offer)?.id !== parameters.categoryId) fields.push('kategoria');
        const externalAttributes = ErliExternalAttributesSchema.safeParse(offer.externalAttributes);
        for (const { id, value } of parameters.changes) {
            const saved = externalAttributes.data?.find((attribute) => attribute.id === id && attribute.source === 'marketplace');
            const expected = patch.externalAttributes?.find((attribute) => attribute.id === id && attribute.source === 'marketplace');
            if (externalAttributes.success && (value ? saved && expected && matchesParameter(saved, expected) : !saved)) continue;
            const name = parameterNames?.[id] ?? offer.attributes.find((attribute) => attribute.id === id)?.name ?? id;
            fields.push(`parametr „${name}”`);
        }
    }
    return fields.length ? `ERLI nie potwierdziło zmian w polach: ${fields.join(', ')}.` : undefined;
}
