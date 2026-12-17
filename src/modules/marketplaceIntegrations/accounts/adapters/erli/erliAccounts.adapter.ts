import { IntegrationEnvironment, MarketplaceIntegrationChannel, MarketplaceIntegrationStatus } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { encryptSecret } from '../../../../../shared/utils/secretEncryption';
import type { MarketplaceAccountData, MarketplaceAccountsAdapter, PreparedMarketplaceConfiguration } from '../../types/accounts.types';
import type { MarketplacePublicationDefaultsUpdate } from '../../types/accounts.request.types';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { ErliConfigurationSchema } from './erliAccounts.schema';
import { ErliAccountsApiClient } from './erliAccounts.apiClient';
import { ErliConnectionSchema } from '../../../providers/erli/erliConnection.schema';

export class ErliAccountsAdapter implements MarketplaceAccountsAdapter {
    async prepareConfiguration(input: unknown, integrationId: string): Promise<PreparedMarketplaceConfiguration> {
        const { baseUrl, token } = ErliConfigurationSchema.parse(input);
        const account = await this.checkConnection({ apiKey: token, baseUrl, environment: IntegrationEnvironment.PRODUCTION });

        return {
            ...account,
            baseUrl,
            channel: MarketplaceIntegrationChannel.ERLI,
            encryptedApiKey: encryptSecret(token, `marketplace:${integrationId}:encryptedApiKey`),
            status: MarketplaceIntegrationStatus.CONNECTED,
            lastConnectionCheckAt: new Date(),
        };
    }

    async checkConnection(context: MarketplaceConnectionContext): Promise<MarketplaceAccountData> {
        const { baseUrl, apiKey } = this.ensureConnectionConfiguration(context);
        const shop = await ErliAccountsApiClient.getShop(baseUrl, apiKey);

        return {
            name: shop.name,
            externalAccountId: String(shop.id),
            externalUsername: shop.name,
            settings: { shopActive: shop.active, scopes: shop.scopes, markets: shop.markets },
        };
    }

    hasRequiredPublicationDefaults(settings: MarketplacePublicationDefaultsUpdate) {
        return settings.channel === 'ERLI' && settings.defaults.dispatchTime != null;
    }

    private ensureConnectionConfiguration(context: MarketplaceConnectionContext) {
        if (!context.apiKey) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma zapisanego tokenu API ERLI.');
        }
        if (context.environment !== IntegrationEnvironment.PRODUCTION) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Środowisko testowe ERLI nie jest jeszcze obsługiwane.');
        }
        const parsed = ErliConnectionSchema.safeParse({ baseUrl: context.baseUrl, apiKey: context.apiKey });
        if (!parsed.success) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma poprawnego adresu API lub tokenu API ERLI.');
        }
        return parsed.data;
    }
}
