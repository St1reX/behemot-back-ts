import { MarketplaceIntegrationChannel } from '@prisma/client';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { decryptSecret } from '../../../shared/utils/secretEncryption';
import { MarketplaceAccountsRepository } from '../accounts/repositories/accounts.repository';
import { createMarketplaceAdapter } from '../marketplaceAdapter.factory';
import type { MarketplaceConnectionContext } from './types/marketplaceConnection.types';

export async function loadMarketplaceIntegrationForConnection(integrationId: string, expectedChannel?: MarketplaceIntegrationChannel) {
    const integration = await MarketplaceAccountsRepository.findForConnection(integrationId);
    if (!integration || (expectedChannel !== undefined && integration.channel !== expectedChannel)) {
        throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono integracji.');
    }
    return integration;
}

export async function loadOffersIntegration(integrationId: string, expectedChannel?: MarketplaceIntegrationChannel) {
    const integration = await loadMarketplaceIntegrationForConnection(integrationId, expectedChannel);
    if (!integration.isEnabled) {
        throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Integracja jest wyłączona.');
    }
    const adapter = createMarketplaceAdapter(integration.channel).offers;
    if (!adapter) {
        throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Obsługa ofert tego kanału nie jest jeszcze dostępna.');
    }
    return { integration, adapter };
}

export function buildMarketplaceConnectionContext(
    integration: Awaited<ReturnType<typeof loadMarketplaceIntegrationForConnection>>,
): MarketplaceConnectionContext {
    const { id, channel, encryptedApiKey, encryptedPassword } = integration;
    const context: MarketplaceConnectionContext = {
        integrationId: id,
        externalAccountId: integration.externalAccountId,
        environment: integration.environment,
        baseUrl: integration.baseUrl,
        username: integration.externalUsername,
        market: integration.market,
    };

    if (channel === MarketplaceIntegrationChannel.EMAG && encryptedPassword) {
        context.password = decryptSecret(encryptedPassword, `marketplace:${id}:encryptedPassword`);
    }
    if ((channel === MarketplaceIntegrationChannel.ERLI || channel === MarketplaceIntegrationChannel.PRESTASHOP) && encryptedApiKey) {
        context.apiKey = decryptSecret(encryptedApiKey, `marketplace:${id}:encryptedApiKey`);
    }
    return context;
}
