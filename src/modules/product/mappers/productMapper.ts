import type { Prisma } from '@prisma/client';
import { PRODUCT_OPERATION_TIMEOUT_MS } from '../constants/productOperations';
import { mapProductListingContent } from '../../productListingTemplate/mappers/productListingContentMapper';
import type { ProductRepository } from '../repositories/productRepository';
import { hasPendingListingUpdate, PendingDraftCreationSchema } from '../schemas/pendingListingOperation.schema';
import type { ProductResponse } from '../types/product.response.types';

type ProductWithListingData = Awaited<ReturnType<typeof ProductRepository.findAll>>[number];

export function mapProductResponse(product: ProductWithListingData): ProductResponse {
    const { title, summary, description, listingContentError } =
        mapProductListingContent(product);
    const primaryFitment =
        product.productFitments.find((productFitment) => productFitment.isPrimary) ?? null;

    const { deletionStartedAt, deletionError, bolmaPendingFields: _pending, ...data }:
        ProductWithListingData & { bolmaPendingFields?: Prisma.JsonValue } = product;
    const interrupted = deletionStartedAt && !deletionError && Date.now() - product.updatedAt.getTime() >= PRODUCT_OPERATION_TIMEOUT_MS;
    return {
        ...data,
        deletionStatus: !deletionStartedAt ? null : deletionError || interrupted ? 'FAILED' : 'PENDING',
        deletionError: interrupted ? 'Usuwanie zostało przerwane. Ponów operację.' : deletionError,
        canRetryBolmaUpdate: !deletionStartedAt && !product.isLegacy && product.bolmaListings.length > 0
            && (product.bolmaSyncStatus === 'FAILED'
                || (product.bolmaSyncStatus === 'PENDING' && Date.now() - product.updatedAt.getTime() >= 120_000)),
        listingTemplate: product.listingTemplate ? {
            id: product.listingTemplate.id,
            name: product.listingTemplate.name,
        } : null,
        priceInListingContent: Boolean(product.listingTemplate && [
            product.listingTemplate.titleTemplate, product.listingTemplate.descriptionTemplate,
        ].some((template) => /{{\s*price\s*}}/.test(template))),
        bolmaListings: product.bolmaListings.map(({ fitments, ...listing }) => ({
            ...listing, fitmentIds: fitments.map(({ productFitmentId }) => productFitmentId),
        })),
        externalListings: product.externalListings.map((row) => {
            const { integration: { channel, ...integration }, fitments, pendingOperation, updatedAt, ...listing }: typeof row & { pendingOperation?: Prisma.JsonValue; updatedAt?: Date } = row;
            return {
                ...listing, integration, channel, fitmentIds: fitments.map(({ productFitmentId }) => productFitmentId),
                externalUrl: channel === 'ERLI' && listing.publicationStatus !== 'ACTIVE' ? null : listing.externalUrl,
                canRetryPending: !product.isLegacy && !deletionStartedAt && listing.syncStatus === 'PENDING'
                    && updatedAt !== undefined && Date.now() - updatedAt.getTime() >= PRODUCT_OPERATION_TIMEOUT_MS
                    && (listing.externalId ? hasPendingListingUpdate(pendingOperation) : PendingDraftCreationSchema.safeParse(pendingOperation).success),
                canVerifyDraft: !product.isLegacy && listing.syncStatus === 'FAILED' && Boolean(listing.externalId)
                    && !hasPendingListingUpdate(pendingOperation) && PendingDraftCreationSchema.safeParse(pendingOperation).success,
                canRetryUpdate: listing.syncStatus === 'FAILED' && hasPendingListingUpdate(pendingOperation),
            };
        }),
        title,
        summary,
        description,
        listingContentError,
        primaryFitment,
    };
}
