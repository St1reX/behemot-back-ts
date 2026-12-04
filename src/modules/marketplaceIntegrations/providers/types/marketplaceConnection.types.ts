import type { IntegrationEnvironment } from '@prisma/client';

export interface MarketplaceConnectionContext {
    integrationId?: string;
    externalAccountId?: string | null;
    apiKey?: string;
    username?: string | null;
    password?: string;
    market?: string | null;
    environment: IntegrationEnvironment;
    baseUrl?: string | null;
}

