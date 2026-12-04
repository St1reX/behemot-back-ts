import type { IntegrationEnvironment } from '@prisma/client';

export interface MarketplaceConnectionContext {
    integrationId?: string;
    apiKey?: string;
    username?: string | null;
    password?: string;
    market?: string | null;
    environment: IntegrationEnvironment;
    baseUrl?: string | null;
}

