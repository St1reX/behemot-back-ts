import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { MarketplaceIntegrationChannel, MarketplaceIntegrationStatus, OperationStatus } from '@prisma/client';
import { createAuditLog } from '../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { createMarketplaceAdapter } from '../marketplaceAdapter.factory';
import { buildMarketplaceConnectionContext, loadMarketplaceIntegrationForConnection } from '../providers/marketplaceConnection';
import { MarketplaceAccountsRepository } from './repositories/accounts.repository';
import {
    ErliStoredPublicationDefaultsSchema, MarketplacePublicationDefaultsSchema,
} from './schemas/accounts.schema';
import type { MarketplacePublicationDefaultsUpdate } from './types/accounts.request.types';
import type { MarketplaceAccountData, PreparedMarketplaceConfiguration } from './types/accounts.types';

export class MarketplaceAccountsService {
    static async getPublicationOptions(integrationId: string) {
        const integration = await loadMarketplaceIntegrationForConnection(integrationId);
        const adapter = createMarketplaceAdapter(integration.channel).accounts;
        const options = adapter.getPublicationOptions
            ? await adapter.getPublicationOptions(buildMarketplaceConnectionContext(integration))
            : [];
        return { channel: integration.channel, options };
    }

    static async getPublicationDefaults(integrationId: string) {
        const integration = await MarketplaceAccountsRepository.findPublicationDefaults(integrationId);
        this.ensureIntegrationExists(integration);
        return this.parsePublicationDefaults(integration.channel, integration.publicationDefaults);
    }

    static async updatePublicationDefaults(integrationId: string, input: MarketplacePublicationDefaultsUpdate) {
        const adapter = createMarketplaceAdapter(input.channel).accounts;
        await adapter.validatePublicationDefaults?.(input, async () =>
            buildMarketplaceConnectionContext(await loadMarketplaceIntegrationForConnection(integrationId, input.channel)),
        );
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
        const storedIntegration = await loadMarketplaceIntegrationForConnection(integrationId);

        const { encryptedApiKey, encryptedPassword, ...integrationBefore } = storedIntegration;
        const adapter = createMarketplaceAdapter(storedIntegration.channel).accounts;
        let account: MarketplaceAccountData | null = null;
        let errorMessage: string | null = null;

        try {
            account = await adapter.checkConnection(buildMarketplaceConnectionContext(storedIntegration));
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
            ...this.getListingRequirements(account.channel, publicationDefaults),
        }));
    }

    static getListingRequirements(channel: MarketplaceIntegrationChannel, defaults: unknown) {
        const { accounts, offers } = createMarketplaceAdapter(channel);
        let publicationDefaultsConfigured: boolean | null = null;
        if (accounts.hasRequiredPublicationDefaults) {
            const settings = this.safeParsePublicationDefaults(channel, defaults);
            publicationDefaultsConfigured = settings.success && accounts.hasRequiredPublicationDefaults(settings.data);
        }
        return {
            publicationDefaultsConfigured,
            requiresListingShippingRate: Boolean(offers?.getListingShippingRates),
        };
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
