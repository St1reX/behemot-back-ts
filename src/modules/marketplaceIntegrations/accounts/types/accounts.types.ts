import type { MarketplaceIntegrationChannel, MarketplaceIntegrationStatus, Prisma } from '@prisma/client';
import type { MarketplaceConnectionContext } from '../../providers/types/marketplaceConnection.types';
import type { MarketplacePublicationDefaultsUpdate } from './accounts.request.types';

export interface MarketplaceAccountData {
    name: string;
    externalAccountId: string | null;
    externalUsername: string;
    settings: Prisma.InputJsonObject;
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

export interface MarketplaceAccountsAdapter {
    prepareConfiguration(input: unknown, integrationId: string): Promise<PreparedMarketplaceConfiguration>;
    checkConnection(context: MarketplaceConnectionContext): Promise<MarketplaceAccountData>;
    getPublicationOptions?(context: MarketplaceConnectionContext): Promise<
        {
            returnPolicies: { id: string; name: string }[];
            impliedWarranties: { id: string; name: string }[];
            responsibleProducers: { id: string; name: string }[];
        }
        | { id: string; rate: string }[]
        | { id: string; name: string }[]
    >;
    validatePublicationDefaults?(
        input: MarketplacePublicationDefaultsUpdate,
        loadContext: () => Promise<MarketplaceConnectionContext>,
    ): Promise<void>;
    hasRequiredPublicationDefaults?(settings: MarketplacePublicationDefaultsUpdate): boolean;
}
