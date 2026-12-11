import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { MarketplaceIntegrationChannel, MarketplaceIntegrationStatus, OperationStatus } from '@prisma/client';
import { createAuditLog } from '../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { decryptSecret } from '../../../shared/utils/secretEncryption';
import { createMarketplaceAdapter } from '../marketplaceAdapter.factory';
import { PrestashopAccountsAdapter } from './adapters/prestashop/prestashopAccounts.adapter';
import { MarketplaceAccountsRepository } from './repositories/accounts.repository';
import { ErliStoredPublicationDefaultsSchema, MarketplacePublicationDefaultsSchema, PrestashopPublicationDefaultsSchema } from './schemas/accounts.schema';
import type { MarketplacePublicationDefaultsUpdate } from './types/accounts.request.types';
import type { MarketplaceAccountData, PreparedMarketplaceConfiguration } from './types/accounts.types';

export class MarketplaceAccountsService {
    static async getPrestashopTaxRuleGroups(integrationId: string) {
        const integration = await MarketplaceAccountsRepository.findForConnectionCheck(integrationId);
        this.ensureIntegrationExists(integration, MarketplaceIntegrationChannel.PRESTASHOP);
        const { baseUrl, encryptedApiKey, externalAccountId, environment } = integration;
        const apiKey = encryptedApiKey ? decryptSecret(encryptedApiKey, `marketplace:${integrationId}:encryptedApiKey`) : undefined;
        return new PrestashopAccountsAdapter().getTaxRuleGroups({ apiKey, baseUrl, externalAccountId, environment });
    }

    static async getPublicationDefaults(integrationId: string) {
        const integration = await MarketplaceAccountsRepository.findPublicationDefaults(integrationId);
        this.ensureIntegrationExists(integration);
        return this.parsePublicationDefaults(integration.channel, integration.publicationDefaults);
    }

    static async updatePublicationDefaults(integrationId: string, input: MarketplacePublicationDefaultsUpdate) {
        if (input.channel === 'PRESTASHOP' && input.defaults.taxRulesGroupId != null) {
            const { taxRulesGroupId } = input.defaults;
            const groups = await this.getPrestashopTaxRuleGroups(integrationId);
            if (!groups.some(({ id }) => id === taxRulesGroupId)) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybierz aktywną grupę reguł VAT dostępną w tym sklepie PrestaShop.');
            }
        }
        const { previous, settings, changed } = await MarketplaceAccountsRepository.withIntegrationLock(integrationId, async (tx) => {
            const integration = await MarketplaceAccountsRepository.findPublicationDefaults(integrationId, tx);
            this.ensureIntegrationExists(integration);
            if (integration.channel !== input.channel) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Ustawienia publikacji nie pasują do kanału tego konta.');
            }

            const previous = this.parsePublicationDefaults(integration.channel, integration.publicationDefaults);
            const defaults = Object.fromEntries(Object.entries({ ...previous.defaults, ...input.defaults }).filter(([, value]) => value != null));
            const settings = this.parsePublicationDefaults(input.channel, defaults);
            const changed = !isDeepStrictEqual(previous.defaults, settings.defaults);
            if (changed) await MarketplaceAccountsRepository.updatePublicationDefaults(integrationId, input.channel, settings.defaults, tx);
            return { previous, settings, changed };
        });
        if (changed) await createAuditLog({
            entityName: ENTITIES.INTEGRATION,
            entityId: integrationId,
            action: ACTIONS.UPDATE,
            operationStatus: OperationStatus.SUCCESS,
            dataBefore: { publicationDefaults: previous.defaults },
            dataAfter: { publicationDefaults: settings.defaults },
            comment: 'Zapisano domyślne ustawienia publikacji ofert.',
        });
        return settings;
    }

    private static parsePublicationDefaults(channel: MarketplaceIntegrationChannel, defaults: unknown) {
        const parsed = channel === 'ERLI'
            ? ErliStoredPublicationDefaultsSchema.safeParse(defaults ?? {})
            : MarketplacePublicationDefaultsSchema.safeParse({ channel, defaults: defaults ?? {} });
        if (!parsed.success) {
            throw new AppError(ErrorNames.DATABASE_ERROR, 500, 'Zapisane ustawienia publikacji mają nieprawidłowy format.');
        }
        return parsed.data;
    }

    static async checkConnection(integrationId: string) {
        const storedIntegration = await MarketplaceAccountsRepository.findForConnectionCheck(integrationId);
        this.ensureIntegrationExists(storedIntegration);

        const { encryptedApiKey, encryptedPassword, ...integrationBefore } = storedIntegration;
        const adapter = createMarketplaceAdapter(storedIntegration.channel).accounts;
        let account: MarketplaceAccountData | null = null;
        let errorMessage: string | null = null;

        try {
            const apiKey = encryptedApiKey ? decryptSecret(encryptedApiKey, `marketplace:${integrationId}:encryptedApiKey`) : undefined;
            const password = encryptedPassword ? decryptSecret(encryptedPassword, `marketplace:${integrationId}:encryptedPassword`) : undefined;
            account = await adapter.checkConnection({
                integrationId,
                apiKey,
                password,
                username: storedIntegration.externalUsername,
                market: storedIntegration.market,
                environment: storedIntegration.environment,
                baseUrl: storedIntegration.baseUrl,
            });
        } catch (error) {
            errorMessage = error instanceof AppError
                ? error.message
                : 'Nie udało się sprawdzić połączenia. Sprawdź konfigurację integracji i klucz szyfrujący serwera.';
        }

        const checkedAt = new Date();
        const integration = await MarketplaceAccountsRepository.updateConnectionCheck(integrationId, account ? {
            ...account,
            status: MarketplaceIntegrationStatus.CONNECTED,
            lastConnectionCheckAt: checkedAt,
            lastErrorAt: null,
            lastErrorMessage: null,
        } : {
            status: MarketplaceIntegrationStatus.ERROR,
            lastConnectionCheckAt: checkedAt,
            lastErrorAt: checkedAt,
            lastErrorMessage: errorMessage,
        });

        await createAuditLog({
            entityName: ENTITIES.INTEGRATION,
            entityId: integrationId,
            action: ACTIONS.UPDATE,
            operationStatus: account ? OperationStatus.SUCCESS : OperationStatus.FAILED,
            dataBefore: integrationBefore,
            dataAfter: integration,
            comment: errorMessage ?? 'Sprawdzono połączenie i odświeżono dane konta.',
        });

        return { integration, error: errorMessage };
    }

    static async getIntegrations() {
        const accounts = await MarketplaceAccountsRepository.findAll();
        return accounts.map(({ publicationDefaults, ...account }) => {
            if (account.channel === 'PRESTASHOP') {
                const settings = PrestashopPublicationDefaultsSchema.safeParse(publicationDefaults ?? {});
                return { ...account, publicationDefaultsConfigured: settings.success && settings.data.taxRulesGroupId != null };
            }
            if (account.channel !== 'ERLI') return { ...account, publicationDefaultsConfigured: null };
            const settings = ErliStoredPublicationDefaultsSchema.safeParse(publicationDefaults ?? {});
            return { ...account, publicationDefaultsConfigured: settings.success && settings.data.defaults.dispatchTime != null };
        });
    }

    static async createIntegration(channel: MarketplaceIntegrationChannel, input: unknown) {
        const adapter = createMarketplaceAdapter(channel).accounts;
        const id = randomUUID();
        const configuration = await adapter.prepareConfiguration(input, id);

        await this.ensureIntegrationIsAvailable(configuration);

        const integration = await MarketplaceAccountsRepository.create(id, configuration);
        await createAuditLog({
            entityName: ENTITIES.INTEGRATION,
            entityId: integration.id,
            action: ACTIONS.CREATE,
            operationStatus: OperationStatus.SUCCESS,
            dataBefore: null,
            dataAfter: integration,
        });

        return integration;
    }

    static async reconnectIntegration(integrationId: string, channel: MarketplaceIntegrationChannel, input: unknown) {
        const previous = await MarketplaceAccountsRepository.findById(integrationId);
        this.ensureIntegrationExists(previous, channel);

        const configuration = await createMarketplaceAdapter(channel).accounts.prepareConfiguration(input, integrationId);
        this.ensureExternalAccountMatches(configuration.externalAccountId, previous.externalAccountId);
        const integration = await MarketplaceAccountsRepository.updateConfiguration(integrationId, configuration);
        await createAuditLog({
            entityName: ENTITIES.INTEGRATION,
            entityId: integrationId,
            action: ACTIONS.UPDATE,
            operationStatus: OperationStatus.SUCCESS,
            dataBefore: previous,
            dataAfter: integration,
            comment: 'Ponownie autoryzowano integrację.',
        });
        return integration;
    }

    static async deleteIntegration(integrationId: string) {
        const integration = await MarketplaceAccountsRepository.findById(integrationId);
        this.ensureIntegrationExists(integration);

        await MarketplaceAccountsRepository.softDelete(integrationId);
        await createAuditLog({
            entityName: ENTITIES.INTEGRATION,
            entityId: integrationId,
            action: ACTIONS.DELETE,
            operationStatus: OperationStatus.SUCCESS,
            dataBefore: integration,
            dataAfter: null,
        });

        return { message: 'Integracja i powiązane oferty zostały usunięte.' };
    }

    private static ensureIntegrationExists<T extends { channel: MarketplaceIntegrationChannel }>(
        integration: T | null,
        channel?: MarketplaceIntegrationChannel,
    ): asserts integration is T {
        if (!integration || (channel !== undefined && integration.channel !== channel)) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono integracji.');
        }
    }

    private static async ensureIntegrationIsAvailable(configuration: PreparedMarketplaceConfiguration) {
        if (await MarketplaceAccountsRepository.findExisting(configuration)) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Ta integracja jest już dodana.');
        }
    }

    private static ensureExternalAccountMatches(externalAccountId: string | null, previousExternalAccountId: string | null) {
        if (externalAccountId !== previousExternalAccountId) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Zaloguj się do tego samego konta, które jest przypisane do integracji.');
        }
    }
}
