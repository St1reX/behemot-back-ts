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

export interface MarketplaceCategorySyncProgress {
    processed: number;
    pages: number;
    remainingBranches?: number;
    reused?: boolean;
}

export interface MarketplaceListingsSyncProgress {
    stage: 'loading' | 'linking' | 'waiting';
    processed: number;
    total: number | null;
    counts: MarketplaceListingsSyncCounts;
    message?: string;
    categories?: MarketplaceCategorySyncProgress;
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
    categories?: MarketplaceCategorySyncProgress;
}

export type MarketplaceListingsSyncEvent =
    | ({ type: 'progress' } & MarketplaceListingsSyncProgress)
    | ({ type: 'complete' } & MarketplaceListingsSyncCompletion)
    | { type: 'heartbeat' }
    | { type: 'error'; message: string };
