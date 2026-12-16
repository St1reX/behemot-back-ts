import type { ListingPublicationStatus } from '@prisma/client';
import type { UploadedFile } from '../../../../types/upload.types';
import type { MarketplaceConnectionContext } from '../../providers/types/marketplaceConnection.types';
import type { MarketplaceListingCreationParametersQuery, MarketplaceListingUpdate } from './offers.request.types';
import type {
    AllegroListingEditOptions, EmagListingEditFeatures, EmagListingEditOptions, ErliListingEditOptions, MarketplaceListingDetails, MarketplaceListingImages, MarketplaceListingOption,
    MarketplaceListingPreview, MarketplaceListingPublication, PrestashopListingEditFeatures, PrestashopListingEditOptions,
    MarketplaceListingCategoriesPage, MarketplaceListingSetupParameters,
} from './offers.response.types';

export interface MarketplaceOffersAdapter {
    getListings(context: MarketplaceConnectionContext, options?: MarketplaceListingsPageOptions): Promise<MarketplaceListingsPage>;
    getListingDetails?(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingDetails>;
    getListingPreview?(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingPreview>;
    getListingEditOptions?(context: MarketplaceConnectionContext, externalId: string):
        Promise<PrestashopListingEditOptions | AllegroListingEditOptions | ErliListingEditOptions | EmagListingEditOptions>;
    getListingEditCategories?(context: MarketplaceConnectionContext, languageId?: string): Promise<MarketplaceListingOption[]>;
    getListingEditFeatures?(context: MarketplaceConnectionContext, externalId: string): Promise<PrestashopListingEditFeatures | EmagListingEditFeatures>;
    getListingCreationCategories?(context: MarketplaceConnectionContext, query: MarketplaceListingCategoriesQuery): Promise<MarketplaceListingCategoriesPage>;
    getListingCreationCategoryBranches?(context: MarketplaceConnectionContext, parentIds: (string | undefined)[]): Promise<MarketplaceListingCategoriesPage[]>;
    getListingCreationParameters?(context: MarketplaceConnectionContext, categoryId: string, query: MarketplaceListingCreationParametersQuery):
        Promise<MarketplaceListingSetupParameters>;
    getListingShippingRates?(context: MarketplaceConnectionContext): Promise<{ id: string; name: string }[]>;
    updateListing?(context: MarketplaceConnectionContext, externalId: string, input: MarketplaceListingUpdate):
        Promise<void | MarketplaceListingDetails>;
    updateListingImage?(context: MarketplaceConnectionContext, externalId: string, change: { file: UploadedFile } | { imageId: string }): Promise<MarketplaceListingImages>;
    setListingPublication?(context: MarketplaceConnectionContext, externalId: string, status: 'ACTIVE' | 'ENDED'): Promise<MarketplaceListingPublication>;
    getListingPublication?(context: MarketplaceConnectionContext, externalId: string, operationId?: string): Promise<MarketplaceListingPublication>;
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
