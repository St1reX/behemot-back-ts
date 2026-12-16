import { setTimeout as delay } from 'node:timers/promises';
import { appWinston } from '../../../config/logger/appWinston';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { createAuditLog } from '../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { MarketplaceOfferSyncRepository } from './repositories/offerSync.repository';
import { getListingCategoryCatalogueScope, loadListingCategoryCatalogue } from '../providers/listingCategoryCatalogue';
import { MarketplaceOffersRepository } from '../offers/repositories/offers.repository';
import type { MarketplaceCategorySyncProgress, MarketplaceListingsSyncCompletion, MarketplaceListingsSyncProgress } from './types/offerSync.response.types';
import { buildMarketplaceConnectionContext, loadOffersIntegration } from '../providers/marketplaceConnection';

export class MarketplaceOfferSyncService {
    private static readonly categorySyncs = new Map<string, Promise<MarketplaceCategorySyncProgress>>();

    static async synchronizeListings(
        integrationId: string,
        userId: string,
        isDisconnected: () => boolean,
        onProgress: (progress: MarketplaceListingsSyncProgress) => void,
    ): Promise<MarketplaceListingsSyncCompletion> {
        const { integration, adapter } = await loadOffersIntegration(integrationId);
        const context = buildMarketplaceConnectionContext(integration);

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
        let total: number | null = null;
        let offset = 0;
        let completed = false;
        let errorMessage: string | undefined;
        let categoryProgress: MarketplaceCategorySyncProgress | undefined;
        const progress = (stage: MarketplaceListingsSyncProgress['stage'], message?: string) =>
            onProgress({
                stage, processed, total, counts: { ...counts },
                ...(message ? { message } : {}),
                ...(categoryProgress ? { categories: categoryProgress } : {}),
            });
        const wait = async (milliseconds: number) => {
            const deadline = Date.now() + milliseconds;
            while (Date.now() < deadline) {
                ensureActive();
                await delay(Math.min(1000, Math.max(0, deadline - Date.now())));
            }
        };
        const loadWithRetry = async <T>(load: () => Promise<T>, message?: string) => {
            for (let attempt = 0; ; attempt++) {
                ensureActive();
                try {
                    return await load();
                } catch (error) {
                    if (!(error instanceof AppError) || error.statusCode !== 429 || attempt >= 3) throw error;
                    const seconds = 60 * (attempt + 1);
                    progress('waiting', `Integracja ograniczyła zapytania. Ponowienie za ${seconds} s (próba ${attempt + 1}/3).`);
                    await wait(seconds * 1000);
                    ensureActive();
                    progress('loading', message);
                }
            }
        };

        try {
            progress('loading');
            while (true) {
                const page = await loadWithRetry(() => adapter.getListings(context, { offset }));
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
                    const result = await MarketplaceOfferSyncRepository.linkListings(integrationId, integration.channel, batch, userId, importedAt);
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
            total = processed;

            const { getListingCreationCategories, getListingCreationCategoryBranches } = adapter;
            if (integration.channel !== 'PRESTASHOP' && getListingCreationCategories) {
                const { channel } = integration;
                const scope = getListingCategoryCatalogueScope(integration);
                const key = `${channel}:${scope}`;
                const message = 'Pobieranie katalogu kategorii…';
                categoryProgress = { processed: 0, pages: 0 };
                let pending = this.categorySyncs.get(key);
                let sharedProgress: MarketplaceCategorySyncProgress | undefined;
                while (pending) {
                    progress('loading', 'Oczekiwanie na trwające pobieranie tego katalogu…');
                    sharedProgress = await pending.catch(() => undefined);
                    ensureActive();
                    if (sharedProgress) break;
                    pending = this.categorySyncs.get(key);
                }

                if (sharedProgress) {
                    categoryProgress = { processed: sharedProgress.processed, pages: 0, reused: true };
                } else {
                    const sync = (async () => {
                        const fetchedAt = new Date();
                        const catalogue = channel === 'EMAG' ? null : await MarketplaceOffersRepository.findCategoryCatalogue(channel, scope);
                        ensureActive();
                        if (catalogue?.syncedAt && fetchedAt.getTime() - catalogue.syncedAt.getTime() < 60 * 60_000) {
                            const count = await MarketplaceOffersRepository.countListingCategories(channel, scope);
                            return { processed: count, pages: 0, reused: true };
                        }
                        progress('loading', message);
                        const categories = await loadListingCategoryCatalogue(
                            (query) => loadWithRetry(() => getListingCreationCategories.call(adapter, context, query), message),
                            getListingCreationCategoryBranches && ((parentIds) =>
                                loadWithRetry(() => getListingCreationCategoryBranches.call(adapter, context, parentIds), message)),
                            (update) => {
                                categoryProgress = update;
                                progress('loading', message);
                            },
                        );
                        ensureActive();
                        progress('loading', 'Zapisywanie katalogu kategorii…');
                        await MarketplaceOfferSyncRepository.replaceListingCategories(integrationId, channel, scope, categories, fetchedAt);
                        return categoryProgress ?? { processed: categories.length, pages: 0 };
                    })().finally(() => this.categorySyncs.delete(key));
                    this.categorySyncs.set(key, sync);
                    categoryProgress = await sync;
                    ensureActive();
                }
            }
            completed = true;
        } catch (error) {
            errorMessage = error instanceof AppError ? error.message : 'Nie udało się zakończyć synchronizacji ofert. Zapisane powiązania pozostają w bazie; możesz ponowić synchronizację.';
            if (categoryProgress) errorMessage = `Katalog kategorii: ${errorMessage}`;
            else if (error instanceof AppError && error.name === ErrorNames.EXTERNAL_SERVICE_ERROR) errorMessage = `Pobieranie ofert: ${errorMessage}`;
            appWinston.error(`Marketplace listings synchronization for ${integrationId} interrupted: ${errorMessage}`);
        }

        const finishedAt = new Date();
        await MarketplaceOfferSyncRepository.updateListingSyncResult(integrationId, finishedAt, errorMessage ?? null);
        const result: MarketplaceListingsSyncCompletion = {
            completed, processed, total, counts, issues, startedAt, finishedAt: finishedAt.toISOString(),
            ...(errorMessage ? { error: errorMessage } : {}),
            ...(categoryProgress ? { categories: categoryProgress } : {}),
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
