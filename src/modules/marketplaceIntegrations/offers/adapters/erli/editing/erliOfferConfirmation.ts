import { isDeepStrictEqual } from 'node:util';
import { sanitizeListingHtml } from '../../../../../productListingTemplate/utils/rendering/listingHtml';
import type { ErliParameterUpdate } from '../../../types/offers.request.types';
import { ErliExternalAttributesSchema, type ErliExternalAttribute, type ErliOfferDetails } from '../erliOffers.schema';
import { getErliOfferCategory } from './erliOfferParameters';
import type { ErliOfferPatch } from './erliOfferUpdate';

function normalizeDescriptionText(content: string) {
    return sanitizeListingHtml(content, false, ['h1']).replace(/<(\/?)strong>/g, '<$1b>').trim();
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
            : sanitizeListingHtml(offer.externalDescription ?? '', true, ['h1']).trim() === description.trim();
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

function matchesParameter(actual: ErliOfferDetails['attributes'][number] | undefined, expected: ErliExternalAttribute | undefined) {
    if (!expected) return !actual || (Array.isArray(actual.values) && actual.values.length === 0);
    if (!actual) return false;
    if (expected.type === 'dictionary') {
        return isDeepStrictEqual([...(actual.valueIds ?? [])].sort(), expected.values.map(({ id }) => id).sort());
    }
    if (expected.type === 'range') {
        return !Array.isArray(actual.values) && actual.values.from === expected.values.from && actual.values.to === expected.values.to;
    }
    return Array.isArray(actual.values) && isDeepStrictEqual(actual.values.map(String).sort(), expected.values.map(String).sort());
}

export function confirmsErliOfferPatch(offer: ErliOfferDetails, patch: ErliOfferPatch, parameters?: ErliParameterUpdate) {
    if (patch.weight !== undefined && offer.weight !== patch.weight) return false;
    if (patch.name !== undefined && offer.name !== patch.name) return false;
    if (patch.sku !== undefined && (offer.sku ?? '') !== patch.sku) return false;
    if (patch.price !== undefined && offer.price !== patch.price) return false;
    if (patch.stock !== undefined && offer.stock !== patch.stock) return false;
    if (patch.images && !matchesGallery(offer, patch.images)) return false;
    if (patch.description !== undefined && !matchesDescription(offer, patch.description)) return false;
    if (!parameters) return true;
    if (getErliOfferCategory(offer)?.id !== parameters.categoryId) return false;
    const externalAttributes = ErliExternalAttributesSchema.safeParse(offer.externalAttributes);
    if (!externalAttributes.success) return false;
    return parameters.changes.every(({ id, value }) => {
        const actual = offer.attributes.find((attribute) => attribute.id === id);
        const saved = externalAttributes.data?.find((attribute) => attribute.id === id && attribute.source === 'marketplace');
        if (!value) return !saved && matchesParameter(actual, undefined);
        const expected = patch.externalAttributes?.find((attribute) => attribute.id === id && attribute.source === 'marketplace');
        return Boolean(saved && expected && matchesParameter(actual, expected));
    });
}
