import { IntegrationEnvironment, MarketplaceIntegrationChannel, MarketplaceIntegrationStatus } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { encryptSecret } from '../../../../../shared/utils/secretEncryption';
import type { MarketplaceAccountData, MarketplaceAccountsAdapter, PreparedMarketplaceConfiguration } from '../../types/accounts.types';
import type { MarketplacePublicationDefaultsUpdate } from '../../types/accounts.request.types';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { PrestashopAccountsApiClient } from './prestashopAccounts.apiClient';
import { PrestashopConnectionSchema } from '../../../providers/prestashop/prestashopConnection.schema';

export class PrestashopAccountsAdapter implements MarketplaceAccountsAdapter {
    async prepareConfiguration(input: unknown, integrationId: string): Promise<PreparedMarketplaceConfiguration> {
        const { baseUrl, apiKey } = PrestashopConnectionSchema.parse(input);
        const account = await this.checkConnection({ apiKey, baseUrl, environment: IntegrationEnvironment.PRODUCTION });
        return {
            ...account,
            baseUrl,
            channel: MarketplaceIntegrationChannel.PRESTASHOP,
            encryptedApiKey: encryptSecret(apiKey, `marketplace:${integrationId}:encryptedApiKey`),
            status: MarketplaceIntegrationStatus.CONNECTED,
            lastConnectionCheckAt: new Date(),
        };
    }

    async checkConnection(context: MarketplaceConnectionContext): Promise<MarketplaceAccountData> {
        const { baseUrl, apiKey } = this.ensureConnectionConfiguration(context);
        const shop = await PrestashopAccountsApiClient.getFirstShop(baseUrl, apiKey);
        return {
            name: shop.name,
            externalAccountId: shop.id,
            externalUsername: shop.name,
            settings: { shopActive: shop.active, shopGroupId: shop.id_shop_group },
        };
    }

    async getPublicationOptions(context: MarketplaceConnectionContext) {
        const { baseUrl, apiKey } = this.ensureConnectionConfiguration(context);
        const shopId = context.externalAccountId;
        if (!shopId || !/^[1-9]\d*$/.test(shopId)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma poprawnego identyfikatora sklepu PrestaShop. Sprawdź połączenie i odśwież dane konta.');
        }
        return PrestashopAccountsApiClient.getTaxRuleGroups(baseUrl, apiKey, shopId);
    }

    async validatePublicationDefaults(input: MarketplacePublicationDefaultsUpdate, loadContext: () => Promise<MarketplaceConnectionContext>) {
        if (input.channel !== 'PRESTASHOP' || input.defaults.taxRulesGroupId == null) return;
        const { taxRulesGroupId } = input.defaults;
        const options = await this.getPublicationOptions(await loadContext());
        if (!options.some(({ id }) => id === taxRulesGroupId)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybierz aktywną grupę reguł VAT dostępną w tym sklepie PrestaShop.');
        }
    }

    hasRequiredPublicationDefaults(settings: MarketplacePublicationDefaultsUpdate) {
        return settings.channel === 'PRESTASHOP' && settings.defaults.taxRulesGroupId != null;
    }

    private ensureConnectionConfiguration(context: MarketplaceConnectionContext) {
        if (!context.apiKey) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma zapisanego klucza API PrestaShop.');
        }
        const parsed = PrestashopConnectionSchema.safeParse({ baseUrl: context.baseUrl, apiKey: context.apiKey });
        if (!parsed.success) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma poprawnego adresu HTTPS sklepu lub klucza API PrestaShop.');
        }
        return parsed.data;
    }
}
