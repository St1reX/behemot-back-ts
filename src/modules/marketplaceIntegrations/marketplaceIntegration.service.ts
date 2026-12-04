import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { appWinston } from '../../config/logger/appWinston';
import { MarketplaceIntegrationChannel, MarketplaceIntegrationStatus, OperationStatus } from '@prisma/client';
import { createAuditLog } from '../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../shared/constants/actions';
import { ENTITIES } from '../../shared/constants/entities';
import { createMarketplaceAdapter } from './marketplaceAdapter.factory';
import { MarketplaceIntegrationRepository } from './repositories/marketplaceIntegrationRepository';
import { AppError, ErrorNames } from '../../errors/errorHandler';
import { decryptSecret } from '../../shared/utils/secretEncryption';
import type {
    MarketplaceAccountData,
    MarketplaceConnectionContext,
    MarketplaceListingsPage,
    MarketplaceListingsSyncCompletion,
    MarketplaceListingsSyncProgress,
    PreparedMarketplaceConfiguration,
} from './types/marketplaceAdapter.types';

export class MarketplaceIntegrationService {
    static async synchronizeListings(integrationId: string, userId: string, isDisconnected: () => boolean,
        onProgress: (progress: MarketplaceListingsSyncProgress) => void): Promise<MarketplaceListingsSyncCompletion> {
        const integration = await MarketplaceIntegrationRepository.findForConnectionCheck(integrationId);
        if (!integration) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono integracji.');
        }
        if (!integration.isEnabled) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Integracja jest wyłączona.');
        }

        const adapter = createMarketplaceAdapter(integration.channel);
        if (!adapter.getListings) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Synchronizacja ofert tego kanału nie jest jeszcze obsługiwana.');
        }
        const getListings = adapter.getListings.bind(adapter);
        const context: MarketplaceConnectionContext = {
            integrationId,
            environment: integration.environment,
            baseUrl: integration.baseUrl,
            username: integration.externalUsername,
            market: integration.market,
            apiKey: integration.encryptedApiKey ? decryptSecret(integration.encryptedApiKey, `marketplace:${integrationId}:encryptedApiKey`) : undefined,
            password: integration.encryptedPassword ? decryptSecret(integration.encryptedPassword, `marketplace:${integrationId}:encryptedPassword`) : undefined,
        };

        const ensureActive = () => {
            if (isDisconnected()) {
                throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Przerwano połączenie z przeglądarką. Zapisane powiązania pozostają w bazie.');
            }
        };
        const startedAt = new Date().toISOString();
        const counts = { created: 0, existing: 0, missingSku: 0, unmatched: 0, conflict: 0 };
        const issues: MarketplaceListingsSyncCompletion['issues'] = [];
        const seen = new Set<string>();
        let processed = 0;
        let total = 0;
        let offset = 0;
        let completed = false;
        let errorMessage: string | undefined;
        const progress = (stage: MarketplaceListingsSyncProgress['stage'], message?: string) =>
            onProgress({ stage, processed, total, counts: { ...counts }, ...(message ? { message } : {}) });
        const wait = async (milliseconds: number) => {
            const deadline = Date.now() + milliseconds;
            while (Date.now() < deadline) {
                ensureActive();
                await delay(Math.min(1000, Math.max(0, deadline - Date.now())));
            }
        };

        try {
            progress('loading');
            while (true) {
                ensureActive();
                let page: MarketplaceListingsPage;
                for (let attempt = 0; ; attempt++) {
                    try {
                        page = await getListings(context, { offset });
                        break;
                    } catch (error) {
                        if (!(error instanceof AppError) || error.statusCode !== 429 || attempt >= 3) throw error;
                        const seconds = 60 * (attempt + 1);
                        progress('waiting', `Integracja ograniczyła zapytania. Ponowienie za ${seconds} s (próba ${attempt + 1}/3).`);
                        await wait(seconds * 1000);
                        ensureActive();
                        progress('loading');
                    }
                }
                total = Math.max(page.totalCount, processed);
                progress('linking');
                const listings = page.listings.filter((listing) => {
                    if (seen.has(listing.externalId)) return false;
                    seen.add(listing.externalId);
                    return true;
                });
                for (let index = 0; index < listings.length; index += 100) {
                    ensureActive();
                    const batch = listings.slice(index, index + 100);
                    const result = await MarketplaceIntegrationRepository.linkListings(integrationId, integration.channel, batch, userId);
                    for (const key of Object.keys(counts) as (keyof typeof counts)[]) counts[key] += result.counts[key];
                    issues.push(...result.issues.slice(0, 20 - issues.length));
                    processed += batch.length;
                    total = Math.max(total, processed);
                    progress('linking');
                }
                if (page.nextOffset === null) break;
                if (page.nextOffset <= offset) {
                    throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Integracja zwróciła nieprawidłową paginację ofert.');
                }
                offset = page.nextOffset;
                await wait(250);
            }
            ensureActive();
            completed = true;
        } catch (error) {
            errorMessage = error instanceof AppError ? error.message : 'Nie udało się zakończyć synchronizacji ofert. Zapisane powiązania pozostają w bazie; możesz ponowić synchronizację.';
            appWinston.error(`Marketplace listings synchronization for ${integrationId} interrupted: ${errorMessage}`);
        }

        const finishedAt = new Date();
        await MarketplaceIntegrationRepository.updateListingSyncResult(integrationId, finishedAt, errorMessage ?? null);
        const result: MarketplaceListingsSyncCompletion = {
            completed, processed, total, counts, issues, startedAt, finishedAt: finishedAt.toISOString(),
            ...(errorMessage ? { error: errorMessage } : {}),
        };
        await createAuditLog({
            userId, entityName: ENTITIES.INTEGRATION, entityId: integrationId, action: ACTIONS.UPDATE,
            operationStatus: completed ? 'SUCCESS' : 'FAILED',
            dataBefore: { lastSuccessfulSyncAt: integration.lastSuccessfulSyncAt },
            dataAfter: result,
            comment: completed ? `Zakończono synchronizację powiązań ofert ${integration.channel}.` : errorMessage,
        });
        return result;
    }

    static async checkConnection(integrationId: string) {
        const storedIntegration = await MarketplaceIntegrationRepository.findForConnectionCheck(integrationId);
        this.ensureIntegrationExists(storedIntegration);

        const { encryptedApiKey, encryptedPassword, ...integrationBefore } = storedIntegration;
        const adapter = createMarketplaceAdapter(storedIntegration.channel);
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
        const integration = await MarketplaceIntegrationRepository.updateConnectionCheck(integrationId, account ? {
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

    static getIntegrations() {
        return MarketplaceIntegrationRepository.findAll();
    }

    static async createIntegration(channel: MarketplaceIntegrationChannel, input: unknown) {
        const adapter = createMarketplaceAdapter(channel);
        const id = randomUUID();
        const configuration = await adapter.prepareConfiguration(input, id);

        await this.ensureIntegrationIsAvailable(configuration);

        const integration = await MarketplaceIntegrationRepository.create(id, configuration);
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
        const previous = await MarketplaceIntegrationRepository.findById(integrationId);
        this.ensureIntegrationExists(previous, channel);

        const configuration = await createMarketplaceAdapter(channel).prepareConfiguration(input, integrationId);
        this.ensureExternalAccountMatches(configuration.externalAccountId, previous.externalAccountId);
        const integration = await MarketplaceIntegrationRepository.updateConfiguration(integrationId, configuration);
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
        const integration = await MarketplaceIntegrationRepository.findById(integrationId);
        this.ensureIntegrationExists(integration);

        await MarketplaceIntegrationRepository.softDelete(integrationId);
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
        if (await MarketplaceIntegrationRepository.findExisting(configuration)) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Ta integracja jest już dodana.');
        }
    }

    private static ensureExternalAccountMatches(externalAccountId: string | null, previousExternalAccountId: string | null) {
        if (externalAccountId !== previousExternalAccountId) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Zaloguj się do tego samego konta, które jest przypisane do integracji.');
        }
    }
}
