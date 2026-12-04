import type { IntegrationEnvironment, MarketplaceIntegrationChannel, MarketplaceIntegrationStatus, Prisma } from '@prisma/client';

export interface MarketplaceAccountData {
    name: string;
    externalAccountId: string | null;
    externalUsername: string;
    settings: Prisma.InputJsonObject;
}

export interface MarketplaceConnectionContext {
    integrationId?: string;
    apiKey?: string;
    username?: string | null;
    password?: string;
    market?: string | null;
    environment: IntegrationEnvironment;
    baseUrl?: string | null;
}

export interface PreparedMarketplaceConfiguration extends MarketplaceAccountData {
    channel: MarketplaceIntegrationChannel;
    encryptedApiKey?: string;
    encryptedPassword?: string;
    encryptedAccessToken?: string;
    encryptedRefreshToken?: string;
    accessTokenExpiresAt?: Date;
    market?: string;
    baseUrl: string;
    status: MarketplaceIntegrationStatus;
    lastConnectionCheckAt: Date;
}

export interface MarketplaceAdapter {
    prepareConfiguration(input: unknown, integrationId: string): Promise<PreparedMarketplaceConfiguration>;
    checkConnection(context: MarketplaceConnectionContext): Promise<MarketplaceAccountData>;
    getListings?(context: MarketplaceConnectionContext, options?: MarketplaceListingsPageOptions): Promise<MarketplaceListingsPage>;
}

export interface MarketplaceListingsPageOptions {
    limit?: number;
    offset?: number;
}

export interface MarketplaceListingsPage {
    listings: {
        externalId: string;
        externalReference: string | null;
    }[];
    totalCount: number;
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
    total: number;
    counts: MarketplaceListingsSyncCounts;
    message?: string;
}

export interface MarketplaceListingsSyncCompletion {
    completed: boolean;
    processed: number;
    total: number;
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
