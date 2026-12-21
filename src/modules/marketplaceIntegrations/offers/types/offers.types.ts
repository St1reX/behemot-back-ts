import type { ListingPublicationStatus } from '@prisma/client';
import type { MarketplacePublicationDefaultsUpdate } from '../../accounts/types/accounts.request.types';
import type { UploadedFile } from '../../../../types/upload.types';
import type { MarketplaceConnectionContext } from '../../providers/types/marketplaceConnection.types';
import type { prepareAllegroContent } from '../adapters/allegro/editing/allegroOfferUpdate';
import type { ErliOfferPatch } from '../adapters/erli/editing/erliOfferUpdate';
import type { EmagListingTranslations, EmagProductSave } from '../adapters/emag/emagOffers.schema';
import type { ManagedListingUpdate, MarketplaceListingCreationParametersQuery, MarketplaceListingDraftSettings, MarketplaceListingUpdate } from './offers.request.types';
import type {
    AllegroListingEditOptions, EmagListingEditFeatures, EmagListingEditOptions, ErliListingEditOptions, MarketplaceListingDetails, MarketplaceListingImages, MarketplaceListingOption,
    MarketplaceListingPreview, MarketplaceListingPublication, PrestashopListingEditFeatures, PrestashopListingEditOptions,
    MarketplaceListingCategoriesPage, MarketplaceListingSetupParameters,
} from './offers.response.types';

export interface MarketplacePublicationResult extends MarketplaceListingPublication {
    externalUrl?: string | null;
}

export type ListingUpdateConfirmation =
    | { channel: 'ALLEGRO'; operationId?: string; content?: Awaited<ReturnType<typeof prepareAllegroContent>> }
    | { channel: 'ERLI'; patch: ErliOfferPatch; parameterNames?: Record<string, string> }
    | { channel: 'EMAG'; salePrice?: number; vatId?: string | null; documentation?: Pick<EmagProductSave, 'name' | 'description' | 'images' | 'brand'> };

export interface ListingUpdateSync {
    content?: ManagedListingUpdate['content'];
    confirmation?: ListingUpdateConfirmation;
    waitForConfirmation: (confirmation: ListingUpdateConfirmation, delayMs: number, timeoutMessage?: string) => Promise<never>;
}

export interface MarketplaceOffersAdapter {
    getListings(context: MarketplaceConnectionContext, options?: MarketplaceListingsPageOptions): Promise<MarketplaceListingsPage>;
    createListingDraft?(context: MarketplaceConnectionContext, draft: MarketplaceListingDraft): Promise<MarketplaceListingDraftResult>;
    prepareListingDeletion(context: MarketplaceConnectionContext, listing: MarketplaceListingDeletionTarget): Promise<MarketplaceListingDeletion>;
    getListingDetails(context: MarketplaceConnectionContext, externalId: string, translate?: boolean): Promise<MarketplaceListingDetails>;
    getListingDetailsForSync?(context: MarketplaceConnectionContext, externalId: string): Promise<{
        details: MarketplaceListingDetails;
        contentLanguage: string;
        draftError?: string;
    }>;
    getListingPreview(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingPreview>;
    getListingEditOptions(context: MarketplaceConnectionContext, externalId: string, managed?: boolean):
        Promise<PrestashopListingEditOptions | AllegroListingEditOptions | ErliListingEditOptions | EmagListingEditOptions>;
    getListingEditCategories?(context: MarketplaceConnectionContext, languageId?: string): Promise<MarketplaceListingOption[]>;
    getListingEditFeatures?(context: MarketplaceConnectionContext, externalId: string): Promise<PrestashopListingEditFeatures | EmagListingEditFeatures>;
    getListingCreationCategories?(context: MarketplaceConnectionContext, query: MarketplaceListingCategoriesQuery): Promise<MarketplaceListingCategoriesPage>;
    getListingCategoriesForSync?(context: MarketplaceConnectionContext): Promise<MarketplaceListingCategoriesPage>;
    getListingCreationCategoryBranches?(context: MarketplaceConnectionContext, parentIds: (string | undefined)[]): Promise<MarketplaceListingCategoriesPage[]>;
    getListingCreationParameters?(context: MarketplaceConnectionContext, categoryId: string, query: MarketplaceListingCreationParametersQuery):
        Promise<MarketplaceListingSetupParameters>;
    getListingShippingRates?(context: MarketplaceConnectionContext): Promise<{ id: string; name: string }[]>;
    updateListing(context: MarketplaceConnectionContext, externalId: string, input: MarketplaceListingUpdate, sync?: ListingUpdateSync):
        Promise<void | MarketplaceListingDetails>;
    updateListingImage?(context: MarketplaceConnectionContext, externalId: string, change: { file: UploadedFile } | { imageId: string }): Promise<MarketplaceListingImages>;
    setListingPublication(context: MarketplaceConnectionContext, externalId: string, status: 'ACTIVE' | 'ENDED'): Promise<MarketplacePublicationResult>;
    getListingPublication(context: MarketplaceConnectionContext, externalId: string, operationId?: string): Promise<MarketplacePublicationResult>;
}

export interface MarketplaceListingDeletionTarget {
    id: string;
    externalId: string | null;
    sku: string;
}

export type MarketplaceListingDeletionResult =
    | { kind: 'deleted' }
    | { kind: 'publication'; publicationStatus: 'INACTIVE' | 'ENDED' };

export type MarketplaceListingDeletion = MarketplaceListingDeletionResult | (() => Promise<MarketplaceListingDeletionResult>);

export interface MarketplaceListingDraft {
    id: string;
    settings: MarketplaceListingDraftSettings;
    defaults: MarketplacePublicationDefaultsUpdate;
    title: string;
    description: string;
    sku: string;
    ean: string | null;
    producer: string;
    grossPrice: string;
    quantity: number;
    weight: string | null;
    images: string[];
    descriptionImages: string[];
    emagTranslations?: Partial<EmagListingTranslations>;
    submissionStarted: boolean;
    submittedSku?: string;
    confirmMissingAllegroDraft?: boolean;
    setSubmissionStarted: (started: boolean) => Promise<void>;
    submissionAccepted?: boolean;
    markSubmissionAccepted: () => Promise<void>;
    waitForConfirmation: (intervalMs: number, timeoutMs: number) => Promise<void>;
}

export interface MarketplaceListingDraftResult {
    externalId: string;
    externalUrl: string | null;
    publicationStatus: ListingPublicationStatus;
    error?: string;
}

export interface MarketplaceListingCategoriesQuery {
    parentId?: string;
    cursor?: number;
    includeBranches?: boolean;
}

export interface MarketplaceListingsPageOptions {
    limit?: number;
    /** Position returned by nextOffset: a row offset or a numeric provider cursor. */
    offset?: number;
}

export interface MarketplaceListingsPage {
    listings: {
        externalId: string;
        externalReference: string | null;
        externalUrl: string | null;
        publicationStatus: ListingPublicationStatus;
    }[];
    totalCount: number | null;
    nextOffset: number | null;
}
