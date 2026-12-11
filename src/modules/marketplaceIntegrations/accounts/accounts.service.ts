import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { MarketplaceIntegrationChannel, MarketplaceIntegrationStatus, OperationStatus } from '@prisma/client';
import { createAuditLog } from '../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { decryptSecret } from '../../../shared/utils/secretEncryption';
import { createMarketplaceAdapter } from '../marketplaceAdapter.factory';
import { AllegroAccessTokenProvider } from '../providers/allegro/oAuth/allegroAccessToken.provider';
import { AllegroAccountsApiClient } from './adapters/allegro/allegroAccounts.apiClient';
import { EmagAccountsAdapter } from './adapters/emag/emagAccounts.adapter';
import { PrestashopAccountsAdapter } from './adapters/prestashop/prestashopAccounts.adapter';
import { MarketplaceAccountsRepository } from './repositories/accounts.repository';
import {
    ErliStoredPublicationDefaultsSchema, MarketplacePublicationDefaultsSchema,
} from './schemas/accounts.schema';
import type { MarketplacePublicationDefaultsUpdate } from './types/accounts.request.types';
import type { MarketplaceAccountData, PreparedMarketplaceConfiguration } from './types/accounts.types';

export class MarketplaceAccountsService {
    static async getPublicationOptions(integrationId: string, expectedChannel?: MarketplaceIntegrationChannel) {
        const integration = await MarketplaceAccountsRepository.findForConnectionCheck(integrationId);
        this.ensureIntegrationExists(integration, expectedChannel);

        const { channel, baseUrl, environment } = integration;
        switch (channel) {
            case MarketplaceIntegrationChannel.ALLEGRO: {
                const options = await AllegroAccessTokenProvider.withAccessToken(integrationId, AllegroAccountsApiClient.getPublicationOptions);
                return { channel, options };
            }
            case MarketplaceIntegrationChannel.EMAG: {
                const { encryptedPassword, externalUsername, market } = integration;
                const password = encryptedPassword ? decryptSecret(encryptedPassword, `marketplace:${integrationId}:encryptedPassword`) : undefined;
                const options = await new EmagAccountsAdapter().getVatRates({ baseUrl, username: externalUsername, password, environment, market });
                return { channel, options };
            }
            case MarketplaceIntegrationChannel.PRESTASHOP: {
                const { encryptedApiKey, externalAccountId } = integration;
                const apiKey = encryptedApiKey ? decryptSecret(encryptedApiKey, `marketplace:${integrationId}:encryptedApiKey`) : undefined;
                const options = await new PrestashopAccountsAdapter().getTaxRuleGroups({ apiKey, baseUrl, externalAccountId, environment });
                return { channel, options };
            }
            case MarketplaceIntegrationChannel.ERLI:
                return { channel, options: [] };
        }
    }

    static async getPublicationDefaults(integrationId: string) {
        const integration = await MarketplaceAccountsRepository.findPublicationDefaults(integrationId);
        this.ensureIntegrationExists(integration);
        return this.parsePublicationDefaults(integration.channel, integration.publicationDefaults);
    }

    static async updatePublicationDefaults(integrationId: string, input: MarketplacePublicationDefaultsUpdate) {
        if (input.channel === MarketplaceIntegrationChannel.ALLEGRO) {
            const { returnPolicyId, impliedWarrantyId } = input.defaults;
            if (returnPolicyId != null || impliedWarrantyId != null) {
                const { channel, options } = await this.getPublicationOptions(integrationId, input.channel);
                if (channel !== input.channel
                    || (returnPolicyId != null && !options.returnPolicies.some(({ id }) => id === returnPolicyId))
                    || (impliedWarrantyId != null && !options.impliedWarranties.some(({ id }) => id === impliedWarrantyId))) {
                    throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybrane ustawienia nie są dostępne na tym koncie Allegro. Odśwież listy i wybierz ponownie.');
                }
            }
        }
        if (input.channel === MarketplaceIntegrationChannel.EMAG && input.defaults.vatId != null) {
            const { vatId } = input.defaults;
            const { channel, options } = await this.getPublicationOptions(integrationId, input.channel);
            if (channel !== input.channel || !options.some(({ id }) => id === vatId)) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybierz stawkę VAT dostępną na rynku tego konta eMAG.');
            }
        }
        if (input.channel === MarketplaceIntegrationChannel.PRESTASHOP && input.defaults.taxRulesGroupId != null) {
            const { taxRulesGroupId } = input.defaults;
            const { channel, options } = await this.getPublicationOptions(integrationId, input.channel);
            if (channel !== input.channel || !options.some(({ id }) => id === taxRulesGroupId)) {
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

    private static safeParsePublicationDefaults(channel: MarketplaceIntegrationChannel, defaults: unknown) {
        return channel === MarketplaceIntegrationChannel.ERLI
            ? ErliStoredPublicationDefaultsSchema.safeParse(defaults ?? {})
            : MarketplacePublicationDefaultsSchema.safeParse({ channel, defaults: defaults ?? {} });
    }

    private static parsePublicationDefaults(channel: MarketplaceIntegrationChannel, defaults: unknown) {
        const parsed = this.safeParsePublicationDefaults(channel, defaults);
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
        return accounts.map(({ publicationDefaults, ...account }) => ({
            ...account,
            publicationDefaultsConfigured: this.arePublicationDefaultsConfigured(account.channel, publicationDefaults),
        }));
    }

    private static arePublicationDefaultsConfigured(channel: MarketplaceIntegrationChannel, defaults: unknown) {
        if (channel === MarketplaceIntegrationChannel.ALLEGRO) return null;
        const settings = this.safeParsePublicationDefaults(channel, defaults);
        if (!settings.success) return false;

        switch (settings.data.channel) {
            case MarketplaceIntegrationChannel.EMAG:
                return settings.data.defaults.vatId != null;
            case MarketplaceIntegrationChannel.PRESTASHOP:
                return settings.data.defaults.taxRulesGroupId != null;
            case MarketplaceIntegrationChannel.ERLI:
                return settings.data.defaults.dispatchTime != null;
            case MarketplaceIntegrationChannel.ALLEGRO:
                return null;
        }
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
