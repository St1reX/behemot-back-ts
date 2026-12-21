import type { MarketplaceIntegrationChannel } from '@prisma/client';
import type { z } from 'zod';
import type { MarketplaceListingDraftSettings } from '../../marketplaceIntegrations/offers/types/offers.request.types';
import type { ListingUpdateConfirmation } from '../../marketplaceIntegrations/offers/types/offers.types';
import type { EmagListingTranslations } from '../../marketplaceIntegrations/offers/adapters/emag/emagOffers.schema';
import type { ProductListingDraftSnapshotSchema, ProductListingUpdateSnapshotSchema } from '../schemas/productListingSnapshot.schema';
import type { UpdateProductDTO } from './product.request.types';
import type { ProductRepository } from '../repositories/productRepository';

export type ProductRecord = NonNullable<Awaited<ReturnType<typeof ProductRepository.findById>>>;
export type ConfirmedListing = Pick<ProductRecord['externalListings'][number], 'id' | 'externalId' | 'publicationStatus'>;

export interface ProductDraftIntegration {
    id: string;
    channel: MarketplaceIntegrationChannel;
    settings: MarketplaceListingDraftSettings;
}

export type PendingListingUpdate = z.infer<typeof ProductListingUpdateSnapshotSchema>['pendingUpdate'];

export type ProductDraftRetry = Omit<z.infer<typeof ProductListingDraftSnapshotSchema>['draftCreation'], 'attemptId'> & {
    listingId: string;
    updatedAt: Date;
};

export interface ProductUpdateOptions {
    integrations?: ProductDraftIntegration[];
    productFitments?: UpdateProductDTO['productFitments'];
    conflictId?: string;
    failedListings?: Map<string, Date>;
    draftRetries?: ProductDraftRetry[];
}

export type ProductListingUpdate = Pick<ProductListingSyncJobData, 'listingId' | 'integrationId' | 'requestedByUserId'>
    & Omit<PendingListingUpdate, 'contentVersion'>;

export interface ProductListingSyncJobData {
    productId: string;
    listingId: string;
    integrationId: string;
    requestedByUserId: string;
    contentVersion: number;
    attemptId?: string;
    confirmation?: ListingUpdateConfirmation;
}

export interface ProductListingDraftJobData {
    listingId: string;
    attemptId?: string;
    productId: string;
    fitmentId: string;
    requestedByUserId?: string;
    settings: MarketplaceListingDraftSettings;
    includePhotosInDescription?: boolean;
    emagTranslations?: Partial<EmagListingTranslations>;
    submissionStarted?: boolean;
    submissionAccepted?: boolean;
    confirmationDeadline?: number;
    confirmMissingAllegroDraft?: boolean;
}
