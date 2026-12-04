import type { MarketplaceConnectionContext } from '../../providers/types/marketplaceConnection.types';
import type { ListingPublicationStatus } from '@prisma/client';

export interface MarketplaceOffersAdapter {
    getListings(context: MarketplaceConnectionContext, options?: MarketplaceListingsPageOptions): Promise<MarketplaceListingsPage>;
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

export interface MarketplaceListingsSyncCounts {
    created: number;
    existing: number;
    missingSku: number;
    unmatched: number;
    conflict: number;
}

export interface MarketplaceListingsSyncIssue {
    externalId: string;
    sku: string | null;
    message: string;
}

export interface MarketplaceListingsSyncProgress {
    stage: 'loading' | 'linking' | 'waiting';
    processed: number;
    total: number | null;
    counts: MarketplaceListingsSyncCounts;
    message?: string;
}

export interface MarketplaceListingsSyncCompletion {
    completed: boolean;
    processed: number;
    total: number | null;
    counts: MarketplaceListingsSyncCounts;
    issues: MarketplaceListingsSyncIssue[];
    startedAt: string;
    finishedAt: string;
    error?: string;
}

export type MarketplaceListingsSyncEvent =
    | ({ type: 'progress' } & MarketplaceListingsSyncProgress)
    | ({ type: 'complete' } & MarketplaceListingsSyncCompletion)
    | { type: 'heartbeat' }
    | { type: 'error'; message: string };
