import { IntegrationEnvironment, MarketplaceIntegrationChannel, MarketplaceIntegrationStatus } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { encryptSecret } from '../../../../../shared/utils/secretEncryption';
import type { MarketplaceAccountData, MarketplaceAccountsAdapter, PreparedMarketplaceConfiguration } from '../../types/accounts.types';
import type { MarketplacePublicationDefaultsUpdate } from '../../types/accounts.request.types';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { EmagAccountsApiClient } from './emagAccounts.apiClient';
import { EmagConnectionSchema } from '../../../providers/emag/emagConnection.schema';
import { getEmagVatRates } from '../../../providers/emag/emag.vat';

export class EmagAccountsAdapter implements MarketplaceAccountsAdapter {
    async prepareConfiguration(input: unknown, integrationId: string): Promise<PreparedMarketplaceConfiguration> {
        const configuration = EmagConnectionSchema.parse(input);
        const account = await this.checkConnection({ ...configuration, environment: IntegrationEnvironment.PRODUCTION });
        return {
            ...account,
            channel: MarketplaceIntegrationChannel.EMAG,
            baseUrl: configuration.baseUrl,
            market: configuration.market,
            encryptedPassword: encryptSecret(configuration.password, `marketplace:${integrationId}:encryptedPassword`),
            status: MarketplaceIntegrationStatus.CONNECTED,
            lastConnectionCheckAt: new Date(),
        };
    }

    async checkConnection(context: MarketplaceConnectionContext): Promise<MarketplaceAccountData> {
        const { baseUrl, market, username, password } = this.ensureConnectionConfiguration(context);
        await EmagAccountsApiClient.checkConnection(baseUrl, username, password);
        return { name: `eMAG ${market} — ${username}`, externalAccountId: null, externalUsername: username, settings: {} };
    }

    async getPublicationOptions(context: MarketplaceConnectionContext) {
        const { baseUrl, username, password } = this.ensureConnectionConfiguration(context);
        const rates = await getEmagVatRates(baseUrl, username, password, AbortSignal.timeout(15_000));
        return rates.map(({ vat_id, vat_rate }) => ({ id: vat_id, rate: vat_rate }));
    }

    async validatePublicationDefaults(input: MarketplacePublicationDefaultsUpdate, loadContext: () => Promise<MarketplaceConnectionContext>) {
        if (input.channel !== 'EMAG' || input.defaults.vatId == null) return;
        const { vatId } = input.defaults;
        const options = await this.getPublicationOptions(await loadContext());
        if (!options.some(({ id }) => id === vatId)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybierz stawkę VAT dostępną na rynku tego konta eMAG.');
        }
    }

    hasRequiredPublicationDefaults(settings: MarketplacePublicationDefaultsUpdate) {
        return settings.channel === 'EMAG' && settings.defaults.vatId != null && settings.defaults.handlingTimeDays != null;
    }

    private ensureConnectionConfiguration(context: MarketplaceConnectionContext) {
        if (context.environment !== IntegrationEnvironment.PRODUCTION) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Środowisko testowe eMAG nie jest jeszcze obsługiwane.');
        }
        const parsed = EmagConnectionSchema.safeParse({
            baseUrl: context.baseUrl,
            market: context.market,
            username: context.username,
            password: context.password,
        });
        if (!parsed.success) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja eMAG nie ma poprawnego adresu API, rynku, e-maila lub hasła.');
        }
        return parsed.data;
    }
}
