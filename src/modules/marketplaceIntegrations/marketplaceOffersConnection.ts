import type { MarketplaceIntegrationChannel } from '@prisma/client';
import { AppError, ErrorNames } from '../../errors/errorHandler';
import { decryptSecret } from '../../shared/utils/secretEncryption';
import { MarketplaceAccountsRepository } from './accounts/repositories/accounts.repository';
import { createMarketplaceAdapter } from './marketplaceAdapter.factory';
import type { MarketplaceConnectionContext } from './providers/types/marketplaceConnection.types';

export async function loadOffersIntegration(integrationId: string, expectedChannel?: MarketplaceIntegrationChannel) {
    const integration = await MarketplaceAccountsRepository.findForConnectionCheck(integrationId);
    if (!integration || (expectedChannel !== undefined && integration.channel !== expectedChannel)) {
        throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono integracji.');
    }
    if (!integration.isEnabled) {
        throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Integracja jest wyłączona.');
    }
    const adapter = createMarketplaceAdapter(integration.channel).offers;
    if (!adapter) {
        throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Obsługa ofert tego kanału nie jest jeszcze dostępna.');
    }
    return { integration, adapter };
}

export function buildOffersConnectionContext(integration: Awaited<ReturnType<typeof loadOffersIntegration>>['integration']): MarketplaceConnectionContext {
    const integrationId = integration.id;
    return {
        integrationId,
        externalAccountId: integration.externalAccountId,
        environment: integration.environment,
        baseUrl: integration.baseUrl,
        username: integration.externalUsername,
        market: integration.market,
        apiKey: integration.encryptedApiKey ? decryptSecret(integration.encryptedApiKey, `marketplace:${integrationId}:encryptedApiKey`) : undefined,
        password: integration.encryptedPassword ? decryptSecret(integration.encryptedPassword, `marketplace:${integrationId}:encryptedPassword`) : undefined,
    };
}
