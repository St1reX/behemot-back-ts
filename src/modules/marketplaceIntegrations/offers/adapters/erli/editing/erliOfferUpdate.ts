import { createHash } from 'node:crypto';
import sanitizeHtml from 'sanitize-html';
import { AppError, ErrorNames } from '../../../../../../errors/errorHandler';
import { hasListingText, sanitizeListingHtml } from '../../../../../productListingTemplate/utils/rendering/listingHtml';
import type { ManagedListingUpdate, MarketplaceListingUpdate } from '../../../types/offers.request.types';
import type { ErliListingEditOptions } from '../../../types/offers.response.types';
import type { ErliExternalAttribute, ErliOfferDetails } from '../erliOffers.schema';

const frozenFields = {
    title: 'name',
    reference: 'sku',
    grossPrice: 'price',
    quantity: 'stock',
    description: 'description',
    gallery: 'images',
    parameters: 'externalAttributes',
} as const;

const descriptionChildren: Record<string, string[]> = {
    root: ['h1', 'h2', 'h3', 'p', 'ol', 'ul'],
    p: ['b', 'br'],
    ol: ['li'],
    ul: ['li'],
    li: ['p', 'b', 'br'],
};

function prepareErliDescriptionText(html: string) {
    const sanitized = sanitizeHtml(html, {
        allowedTags: ['h1', 'h2', 'h3', 'p', 'b', 'br', 'ol', 'ul', 'li'],
        allowedAttributes: {},
        transformTags: { strong: 'b' },
    }).replace(/(<h[123]>)([\s\S]*?)(<\/h[123]>)/g, (_, open: string, text: string, close: string) =>
        open + text.replace(/<[^>]*>/g, '') + close
    ).replace(/<b>([\s\S]*?)<\/b>/g, (_, text: string) =>
        text.split(/<br\s*\/?>/g).map((part) => part ? `<b>${part}</b>` : '').join('<br/>')
    );
    if (!hasListingText(sanitized)) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Usuń puste sekcje tekstowe z opisu oferty.');
    }

    const content = sanitized.includes('<') ? sanitized : `<p>${sanitized}</p>`;
    const parents = ['root'];
    for (const [part, closing, tag] of content.matchAll(/<(\/?)(\w+)\s*\/?>|[^<]+/g)) {
        const parent = parents[parents.length - 1];
        if (closing) {
            parents.pop();
        } else if (tag ? !descriptionChildren[parent]?.includes(tag) : part.trim() && ['root', 'ol', 'ul'].includes(parent)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'ERLI wymaga akapitów i list bez zagnieżdżonych list. Sprawdź formatowanie opisu.');
        } else if (tag && tag !== 'br') {
            parents.push(tag);
        }
    }
    return content.replace(/<br\s*\/?>/g, '<br/>');
}

export function getErliLockedFields(offer: ErliOfferDetails): ErliListingEditOptions['lockedFields'] {
    const fields = Object.keys(frozenFields) as ErliListingEditOptions['lockedFields'];
    return fields.filter((field) => offer.frozen?.[frozenFields[field]] === true);
}

export function getErliGalleryVersion(images: ErliOfferDetails['images']) {
    return createHash('sha256').update(JSON.stringify(images.map(({ url }) => url))).digest('hex');
}

export function erliProductDescription(html: string, images: string[]) {
    return [
        { items: [{ type: 'TEXT' as const, content: prepareErliDescriptionText(html) }] },
        ...images.map((url) => ({ items: [{ type: 'IMAGE' as const, url }] })),
    ];
}

export function buildErliOfferPatch(offer: ErliOfferDetails, input: MarketplaceListingUpdate, content?: ManagedListingUpdate['content']) {
    const { title = content?.title, reference, grossPrice, quantity, erli, ...unsupported } = input;
    const weight = content?.weight === undefined ? undefined : Math.round(content.weight * 1000);
    const gallery = content?.images
        ? [...new Set([...content.images, ...(content.description?.images ?? [])])]
        : erli?.gallery?.urls;
    if (Object.values(unsupported).some((value) => value !== undefined)) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Przekazano pola edycji niedostępne dla ofert ERLI.');
    }
    if (offer.archived) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Oferta jest zarchiwizowana w ERLI.');
    }
    const requested = { title, reference, grossPrice, quantity, description: content?.description ?? erli?.description, gallery, parameters: erli?.parameters };
    if ((weight !== undefined && offer.frozen?.weight) || getErliLockedFields(offer).some((field) => requested[field] !== undefined)) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Co najmniej jedno zmieniane pole jest zamrożone w panelu ERLI. Otwórz edytor ponownie.');
    }

    const price = grossPrice === undefined ? undefined : Math.round(Number(grossPrice) * 100);
    if (price !== undefined && price <= 0) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Podaj dodatnią cenę w walucie oferty.');
    }
    if (quantity !== undefined && quantity < 0) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Stan magazynowy nie może być ujemny.');
    }
    if (erli?.gallery && erli.gallery.version !== getErliGalleryVersion(offer.images)) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Galeria oferty zmieniła się w ERLI. Otwórz edytor ponownie.');
    }
    if (gallery && new Set(gallery).size !== gallery.length) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Każdy adres zdjęcia może wystąpić w galerii tylko raz.');
    }

    const images = gallery?.map((url) => ({ url }));
    const changedDescription = erli?.description;
    if (typeof changedDescription === 'string' && (offer.description?.sections.length || !offer.externalDescription)) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Opis oferty zmienił format w ERLI. Otwórz edytor ponownie.');
    }
    const galleryUrls = new Set(gallery ?? offer.images.map(({ url }) => url));
    const sections = Array.isArray(changedDescription) ? changedDescription.map(({ items }) => ({ items: items.map((item) => {
        if (item.type === 'IMAGE') {
            const existing = offer.description?.sections.some((section) => section.items.some((current) =>
                current.type === 'IMAGE' && current.url === item.url));
            if (!existing && !galleryUrls.has(item.url)) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybierz zdjęcie opisu z galerii oferty.');
            }
            return item;
        }
        return { ...item, content: prepareErliDescriptionText(item.content) };
    }) })) : undefined;
    const description = typeof changedDescription === 'string'
        ? sanitizeListingHtml(changedDescription, true, ['h1'])
        : sections && { sections };

    return {
        ...(title !== undefined && title !== offer.name && { name: title }),
        ...(reference !== undefined && reference !== (offer.sku ?? '') && { sku: reference }),
        ...(price !== undefined && price !== offer.price && { price }),
        ...(quantity !== undefined && quantity !== offer.stock && { stock: quantity }),
        ...(weight !== undefined && weight !== offer.weight && { weight }),
        ...(images && { images }),
        ...(description !== undefined && { description }),
        ...(content?.description && { description: { sections: erliProductDescription(content.description.html, content.description.images) } }),
    };
}

export type ErliOfferPatch = ReturnType<typeof buildErliOfferPatch> & { externalAttributes?: ErliExternalAttribute[] };
