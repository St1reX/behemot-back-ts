import type { MarketplaceIntegrationChannel, IntegrationSyncStatus, ListingPublicationStatus, ProductSide, Prisma } from '@prisma/client';
import type { MarketplaceListingDraftSettings } from '../../marketplaceIntegrations/offers/types/offers.request.types';
import type { ListingUpdateConfirmation } from '../../marketplaceIntegrations/offers/types/offers.types';
import type { EmagListingTranslations } from '../../marketplaceIntegrations/offers/adapters/emag/emagOffers.schema';
import type { PendingListingUpdate, UpdateProductDTO } from '../schemas/product.schema';
import type { ProductRepository } from '../repositories/productRepository';

export type ProductRecord = NonNullable<Awaited<ReturnType<typeof ProductRepository.findById>>>;
export type ConfirmedListing = Pick<ProductRecord['externalListings'][number], 'id' | 'externalId' | 'publicationStatus'>;

export interface ProductDraftIntegration {
    id: string;
    channel: MarketplaceIntegrationChannel;
    settings: MarketplaceListingDraftSettings;
}

export interface ProductDraftRetry {
    listingId: string;
    updatedAt: Date;
    settings: MarketplaceListingDraftSettings;
    submissionStarted: boolean;
    submittedSku?: string;
}

export interface ProductUpdateOptions {
    integrations?: ProductDraftIntegration[];
    productFitments?: UpdateProductDTO['productFitments'];
    conflictId?: string;
    failedListings?: Map<string, Date>;
    draftRetries?: ProductDraftRetry[];
}

export interface ProductResponse {
    id: string;
    isLegacy: boolean;
    isManagedByBehemot: boolean;
    contentVersion: number;
    deletionStatus: 'PENDING' | 'FAILED' | null;
    deletionError: string | null;
    bolmaSyncStatus: IntegrationSyncStatus | null;
    bolmaLastError: string | null;
    canRetryBolmaUpdate: boolean;
    title: string | null;
    summary: string | null;
    description: string | null;
    listingContentError: string | null;
    imagesUrls: string[];
    descriptionImagesUrls: string[];
    includePhotosInDescription: boolean | null;
    bolmaListings: { id: string; externalId: string; categoryId: string; fitmentIds: string[] }[];
    price: Prisma.Decimal | null;
    priceInListingContent: boolean;
    quantity: number | null;
    customName: string | null;
    customSummary: string | null;
    customDescription: string | null;
    internalNote: string | null;
    side: ProductSide | null;
    weight: Prisma.Decimal | null;
    length: Prisma.Decimal | null;
    width: Prisma.Decimal | null;
    height: Prisma.Decimal | null;
    sku: string;
    ean: string | null;
    oem: string[];
    warehouseLocation: string | null;
    warehouse: {
        id: string;
        name: string;
    } | null;
    listingTemplate: {
        id: string;
        name: string;
    } | null;
    department: {
        id: string;
        name: string;
        shortcut: string;
    } | null;
    producer: {
        id: string;
        name: string;
    } | null;
    primaryFitment: ProductResponseFitment | null;
    productFitments: ProductResponseFitment[];
    externalListings: {
        id: string;
        integrationId: string;
        fitmentIds: string[];
        integration: { id: string; name: string; isEnabled: boolean };
        lastSyncedContentVersion: number | null;
        canRetryUpdate?: boolean;
        channel: MarketplaceIntegrationChannel;
        externalId: string | null;
        externalUrl: string | null;
        publicationStatus: ListingPublicationStatus;
        lastImportedAt: Date | null;
        syncStatus: IntegrationSyncStatus;
        lastSyncedAt: Date | null;
        lastError: string | null;
    }[];
    createdAt: Date;
    updatedAt: Date;
}

export interface ProductResponseFitment {
    id: string;
    isPrimary: boolean;
    carBrand: { id: string; name: string } | null;
    carModel: { id: string; name: string; carBrand: { id: string; name: string } } | null;
    carGeneration: {
        id: string;
        startProduction: number;
        endProduction: number | null;
        carModel: {
            id: string;
            name: string;
            carBrand: {
                id: string;
                name: string;
            };
        };
    } | null;
}

export interface DeleteProductResponse {
    message: string;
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
