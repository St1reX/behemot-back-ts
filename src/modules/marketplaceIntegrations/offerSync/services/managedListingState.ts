import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { ManagedListingUpdateSchema } from '../../offers/schemas/offersUpdate.schema';
import type { ManagedListingUpdate } from '../../offers/types/offers.request.types';
import type { ProductRepository } from '../../../product/repositories/productRepository';
import { mapProductListingContent } from '../../../productListingTemplate/mappers/productListingContentMapper';

type Product = NonNullable<Awaited<ReturnType<typeof ProductRepository.findById>>>;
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
