import type { MarketplaceConnectionContext } from '../../providers/types/marketplaceConnection.types';
import type { ListingPublicationStatus } from '@prisma/client';

export interface MarketplaceOffersAdapter {
    getListings(context: MarketplaceConnectionContext, options?: MarketplaceListingsPageOptions): Promise<MarketplaceListingsPage>;
    getListingDetails?(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingDetails>;
    setListingPublication?(context: MarketplaceConnectionContext, externalId: string, status: 'ACTIVE' | 'ENDED'): Promise<MarketplaceListingPublication>;
    getListingPublication?(context: MarketplaceConnectionContext, externalId: string, operationId?: string): Promise<MarketplaceListingPublication>;
}

export interface MarketplaceListingPublication {
    publicationStatus: ListingPublicationStatus | null;
    operationId: string | null;
    retryAfterMs: number;
    error: string | null;
}

export interface MarketplaceListingDetails {
    externalId: string;
    title: string;
    externalReference: string | null;
    publicationStatus: ListingPublicationStatus;
    category: { id: string; name: string | null } | null;
    price: { amount: string; currency: string | null; label?: string } | null;
    stock: { available: number; unit: string } | null;
    images: string[];
    summary: MarketplaceListingDetails['description'] | null;
    description: { items: ({ type: 'TEXT'; content: string } | { type: 'IMAGE'; url: string })[] }[];
    parameterGroups: { title: string; parameters: { name: string; values: string[] }[] }[];
    informationGroups: { title: string; fields: { label: string; value: string }[] }[];
    messages: { type: 'error' | 'warning'; message: string }[];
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
