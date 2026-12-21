import { isDeepStrictEqual } from 'node:util';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { ManagedListingUpdateSchema } from '../../offers/schemas/offersUpdate.schema';
import type { ManagedListingUpdate } from '../../offers/types/offers.request.types';
import type { ProductRepository } from '../../../product/repositories/productRepository';
import { mapProductListingContent } from '../../../productListingTemplate/mappers/productListingContentMapper';

type Product = Awaited<ReturnType<typeof ProductRepository.findAll>>[number];
type Listing = Product['externalListings'][number];

export function expectedListingState(product: Product, listing: Listing, includePhotos = false) {
    const fitmentId = listing.fitments[0]?.productFitmentId;
    const productFitments = fitmentId
        ? product.productFitments.filter(({ id }) => id === fitmentId).map((fitment) => ({ ...fitment, isPrimary: true }))
        : product.productFitments;
    const content = mapProductListingContent({ ...product, productFitments });
    const withPhotos = (listing.channel === 'ALLEGRO' || listing.channel === 'ERLI')
        && (product.includePhotosInDescription ?? includePhotos);

    return {
        ...content,
        sku: product.sku,
        reference: listing.channel === 'ALLEGRO' ? `BHM-${listing.id}`
            : listing.channel === 'EMAG' ? product.sku.replace(/[\s,;]/g, '') : product.sku,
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
    if (!isDeepStrictEqual(previous.images, current.images) || (listing.channel === 'ERLI' && descriptionImagesChanged)) {
        if (!current.images.length) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Zostaw co najmniej jedno zdjęcie produktu.');
        content.images = current.images;
    }
    if (listing.channel === 'ERLI' && previous.weight !== current.weight && current.weight !== null) {
        content.weight = Number(current.weight);
    }
    if (listing.channel === 'EMAG' && previous.producer !== current.producer) content.producer = current.producer;
    return Object.keys(content).length ? content : undefined;
}

function mergeParameters<T>(previous: T[], changes: T[], key: (parameter: T) => string) {
    return [...new Map([...previous, ...changes].map((parameter) => [key(parameter), parameter])).values()];
}

export function mergeListingUpdate(previous: ManagedListingUpdate, changes: ManagedListingUpdate) {
    const input = { ...previous, ...changes };
    if (previous.content && changes.content) input.content = { ...previous.content, ...changes.content };
    if (previous.allegro && changes.allegro) {
        const old = previous.allegro;
        const next = changes.allegro;
        if (next.parameters && (old.categoryId ?? old.parametersCategoryId) !== next.parametersCategoryId) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Najpierw rozwiąż konflikt kategorii Allegro.');
        }
        // An explicit switch to a different category supersedes the old category's parameters.
        if (old.parameters && (next.categoryId ?? next.parametersCategoryId) === old.parametersCategoryId) {
            input.allegro = { ...old, ...next, parameters: mergeParameters(old.parameters, next.parameters ?? [],
                ({ id, productIndex, productId }) => JSON.stringify([id, productIndex, productId])) };
        }
    }
    const erli = changes.erli?.parameters;
    if (previous.erli?.parameters && erli) {
        if (previous.erli.parameters.categoryId !== erli.categoryId) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Kategoria ERLI zmieniła się. Sprawdź oczekujące parametry.');
        }
        input.erli = { ...previous.erli, ...changes.erli, parameters: {
            ...erli, changes: mergeParameters(previous.erli.parameters.changes, erli.changes, ({ id }) => id),
        } };
    }
    if (previous.emag?.parameters && changes.emag?.parameters) {
        input.emag = { ...previous.emag, ...changes.emag, parameters: mergeParameters(
            previous.emag.parameters, changes.emag.parameters, ({ id, tag }) => JSON.stringify([id, tag]),
        ) };
    }
    const merged = ManagedListingUpdateSchema.safeParse(input);
    if (!merged.success) throw new AppError(ErrorNames.CONFLICT, 409, 'Nie można połączyć korekty z oczekującą aktualizacją oferty.');
    return merged.data;
}
