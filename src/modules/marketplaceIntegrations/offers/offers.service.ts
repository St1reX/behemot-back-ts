import { setTimeout as delay } from 'node:timers/promises';
import { appWinston } from '../../../config/logger/appWinston';
import { createAuditLog } from '../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { decryptSecret } from '../../../shared/utils/secretEncryption';
import { createMarketplaceAdapter } from '../marketplaceAdapter.factory';
import { MarketplaceAccountsRepository } from '../accounts/repositories/accounts.repository';
import type { MarketplaceConnectionContext } from '../providers/types/marketplaceConnection.types';
import { MarketplaceOffersRepository } from './repositories/offers.repository';
import type { MarketplaceListingsPage, MarketplaceListingsSyncCompletion, MarketplaceListingsSyncProgress } from './types/offers.types';

export class MarketplaceOffersService {
    static async getListingDetails(integrationId: string, listingId: string) {
        const listing = await MarketplaceOffersRepository.findLinkedListing(integrationId, listingId);
        if (!listing?.externalId) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono powiązanej oferty.');
        }
        const integration = await MarketplaceAccountsRepository.findForConnectionCheck(integrationId);
        if (!integration || integration.channel !== listing.channel) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono integracji oferty.');
        }
        if (!integration.isEnabled) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Integracja jest wyłączona.');
        }
        const adapter = createMarketplaceAdapter(integration.channel).offers;
        if (!adapter?.getListingDetails) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Podgląd ofert tego kanału nie jest jeszcze obsługiwany.');
        }
        return adapter.getListingDetails({
            integrationId,
            externalAccountId: integration.externalAccountId,
            environment: integration.environment,
            baseUrl: integration.baseUrl,
            username: integration.externalUsername,
            market: integration.market,
            apiKey: integration.encryptedApiKey ? decryptSecret(integration.encryptedApiKey, `marketplace:${integrationId}:encryptedApiKey`) : undefined,
            password: integration.encryptedPassword ? decryptSecret(integration.encryptedPassword, `marketplace:${integrationId}:encryptedPassword`) : undefined,
        }, listing.externalId);
    }

    static async synchronizeListings(integrationId: string, userId: string, isDisconnected: () => boolean,
        onProgress: (progress: MarketplaceListingsSyncProgress) => void): Promise<MarketplaceListingsSyncCompletion> {
        const integration = await MarketplaceAccountsRepository.findForConnectionCheck(integrationId);
        if (!integration) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono integracji.');
        }
        if (!integration.isEnabled) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Integracja jest wyłączona.');
        }

        const adapter = createMarketplaceAdapter(integration.channel).offers;
        if (!adapter) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Synchronizacja ofert tego kanału nie jest jeszcze obsługiwana.');
        }
        const getListings = adapter.getListings.bind(adapter);
        const context: MarketplaceConnectionContext = {
            integrationId,
            externalAccountId: integration.externalAccountId,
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
        let total: number | null = 0;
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
                total = page.totalCount === null ? null : Math.max(page.totalCount, processed);
                const importedAt = new Date();
                progress('linking');
                const listings = page.listings.filter((listing) => {
                    if (seen.has(listing.externalId)) return false;
                    seen.add(listing.externalId);
                    return true;
                });
                for (let index = 0; index < listings.length; index += 100) {
                    ensureActive();
                    const batch = listings.slice(index, index + 100);
                    const result = await MarketplaceOffersRepository.linkListings(integrationId, integration.channel, batch, userId, importedAt);
                    for (const key of Object.keys(counts) as (keyof typeof counts)[]) counts[key] += result.counts[key];
                    issues.push(...result.issues.slice(0, 20 - issues.length));
                    processed += batch.length;
                    if (total !== null) total = Math.max(total, processed);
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
            if (total === null) total = processed;
            completed = true;
        } catch (error) {
            errorMessage = error instanceof AppError ? error.message : 'Nie udało się zakończyć synchronizacji ofert. Zapisane powiązania pozostają w bazie; możesz ponowić synchronizację.';
            appWinston.error(`Marketplace listings synchronization for ${integrationId} interrupted: ${errorMessage}`);
        }

        const finishedAt = new Date();
        await MarketplaceAccountsRepository.updateListingSyncResult(integrationId, finishedAt, errorMessage ?? null);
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
}
