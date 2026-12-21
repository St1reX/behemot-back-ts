import { setTimeout as delay } from 'node:timers/promises';
import { appWinston } from '../../../../config/logger/appWinston';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { ProductRepository } from '../../../product/repositories/productRepository';
import type { MarketplaceListingsPage } from '../../offers/types/offers.types';
import { getListingCategoryCatalogueScope, loadListingCategoryCatalogue } from '../../providers/listingCategoryCatalogue';
import { buildMarketplaceConnectionContext, loadOffersIntegration } from '../../providers/marketplaceConnection';
import { compareManagedListing } from '../../offers/services/managedListingState';
import { marketplaceListingSnapshot } from '../../offers/mappers/marketplaceListingSnapshot';
import { readMarketplaceListingPages } from './offerSyncListingPages';
import { MarketplaceNightlySyncRepository } from '../repositories/nightlySync.repository';
import { MarketplaceOfferSyncRepository } from '../repositories/offerSync.repository';
import type { NightlySyncRow } from '../types/nightlySync.types';

type Product = Awaited<ReturnType<typeof ProductRepository.findForNightlyOfferSync>>[number];
type ConnectedAccount = Awaited<ReturnType<typeof loadOffersIntegration>> & {
    label: string;
    context: ReturnType<typeof buildMarketplaceConnectionContext>;
    offers: Map<string, MarketplaceListingsPage['listings'][number]>;
    listingScanComplete: boolean;
    failed: boolean;
};

async function readWithRateLimitRetry<T>(read: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await read();
        } catch (error) {
            if (!(error instanceof AppError) || error.statusCode !== 429 || attempt >= 3) throw error;
            await delay(60_000 * (attempt + 1));
        }
    }
}

export class MarketplaceNightlySyncService {
    static async synchronize(runId: string) {
        const accounts = new Map<string, ConnectedAccount>();
        const completedCatalogues = new Set<string>();

        for (const { id, channel, name, market } of await MarketplaceNightlySyncRepository.findAccounts()) {
            const label = [channel, name, market].filter(Boolean).join(' · ');
            try {
                const { integration, adapter } = await loadOffersIntegration(id, channel);
                const context = buildMarketplaceConnectionContext(integration);
                accounts.set(id, { integration, adapter, context, label, offers: new Map(), listingScanComplete: false, failed: false });
            } catch (error) {
                await this.recordFailure(runId, { account: label, field: 'Połączenie z integracją' }, error);
                await MarketplaceOfferSyncRepository.updateListingSyncResult(id, new Date(), 'Nie udało się połączyć z integracją.');
            }
        }

        for (const account of accounts.values()) {
            try {
                await this.loadOffers(account);
            } catch (error) {
                account.failed = true;
                await this.recordFailure(runId, { account: account.label, field: 'Odczyt listy ofert' }, error);
            }

            const { adapter, integration, context, label } = account;
            const channel = integration.channel;
            const scope = getListingCategoryCatalogueScope(integration);
            const catalogueKey = `${channel}:${scope}`;
            const loadCategories = adapter.getListingCategoriesForSync ?? adapter.getListingCreationCategories;
            if (loadCategories && !completedCatalogues.has(catalogueKey)) {
                try {
                    const fetchedAt = new Date();
                    const loadBranches = adapter.getListingCreationCategoryBranches;
                    const categories = await loadListingCategoryCatalogue(
                        (query) => readWithRateLimitRetry(() => loadCategories.call(adapter, context, query)),
                        loadBranches && ((parentIds) => readWithRateLimitRetry(() => loadBranches.call(adapter, context, parentIds))),
                        () => {},
                    );
                    await MarketplaceOfferSyncRepository.replaceListingCategories(integration.id, channel, scope, categories, fetchedAt, { runId, account: label });
                    completedCatalogues.add(catalogueKey);
                } catch (error) {
                    account.failed = true;
                    await this.recordFailure(runId, { account: label, field: 'Katalog kategorii' }, error);
                }
            }
        }

        let afterId: string | undefined;
        while (true) {
            const products = await ProductRepository.findForNightlyOfferSync(afterId);
            if (!products.length) break;
            for (const product of products) {
                try {
                    await this.synchronizeProduct(runId, product, accounts);
                } catch (error) {
                    await this.recordFailure(runId, { account: 'Behemot', productId: product.id, sku: product.sku,
                        field: 'Synchronizacja produktu' }, error);
                    for (const { integrationId } of product.externalListings) {
                        const account = accounts.get(integrationId);
                        if (account) account.failed = true;
                    }
                }
            }
            afterId = products.at(-1)?.id;
        }

        for (const account of accounts.values()) {
            if (account.listingScanComplete) await this.reportUnlinkedOffers(runId, account);
            await MarketplaceOfferSyncRepository.updateListingSyncResult(account.integration.id, new Date(),
                account.failed ? 'Nocna synchronizacja zakończyła się z błędami. Szczegóły znajdują się w raporcie.' : null);
        }
    }

    private static async loadOffers(account: ConnectedAccount) {
        for await (const page of readMarketplaceListingPages(
            (offset) => readWithRateLimitRetry(() => account.adapter.getListings(account.context, { offset })),
            () => delay(250),
        )) {
            for (const offer of page.listings) account.offers.set(offer.externalId, offer);
        }
        account.listingScanComplete = true;
    }

    private static async synchronizeProduct(runId: string, product: Product, accounts: Map<string, ConnectedAccount>) {
        const unmanagedLegacy = product.isLegacy && !product.isManagedByBehemot;

        for (const listing of product.externalListings) {
            const account = accounts.get(listing.integrationId);
            if (!account || !listing.externalId) continue;
            const { externalId } = listing;
            const { adapter, context, label } = account;
            const row = { account: label, productId: product.id, sku: product.sku, externalId };
            const remote = account.offers.get(externalId);
            account.offers.delete(externalId);
            try {
                if (unmanagedLegacy) {
                    const readPublication = adapter.getListingPublication;
                    if (!readPublication) {
                        throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Integracja nie udostępnia statusu publikacji oferty.');
                    }
                    const { publicationStatus } = await readWithRateLimitRetry(() => readPublication.call(adapter, context, externalId));
                    if (publicationStatus === null || publicationStatus === 'UNKNOWN') {
                        await MarketplaceNightlySyncRepository.record(runId, [{
                            ...row, kind: 'legacy', field: 'Status publikacji',
                            message: 'Oferta istnieje. Integracja nie podała jednoznacznego statusu publikacji.',
                        }]);
                    } else if (publicationStatus !== listing.publicationStatus) {
                        await MarketplaceNightlySyncRepository.record(runId, [{
                            ...row, kind: 'legacy', field: 'Status publikacji', before: listing.publicationStatus, after: publicationStatus,
                        }]);
                    }
                    continue;
                }

                const readDetails = adapter.getListingDetails;
                const readForSync = adapter.getListingDetailsForSync;
                if (!readDetails && !readForSync) {
                    account.failed = true;
                    await MarketplaceNightlySyncRepository.record(runId, [{
                        ...row, kind: 'error', field: 'Odczyt oferty', message: 'Integracja nie udostępnia szczegółów ofert.',
                    }]);
                    continue;
                }

                const observation = await readWithRateLimitRetry(async () => {
                    const result = readForSync
                        ? await readForSync.call(adapter, context, externalId)
                        : readDetails && { details: await readDetails.call(adapter, context, externalId), contentLanguage: undefined };
                    if (!result) throw new Error('Missing marketplace details reader');
                    return { ...result, listing, externalUrl: remote?.externalUrl, snapshot: marketplaceListingSnapshot(result.details) };
                });
                if (!await MarketplaceNightlySyncRepository.listingIsCurrent(listing, product)) {
                    await MarketplaceNightlySyncRepository.record(runId, [{
                        ...row, kind: 'conflict', message: 'Produkt lub oferta zmieniły się podczas odczytu. Porównanie pominięto.',
                    }]);
                    continue;
                }
                const differences = compareManagedListing(product, observation);
                await MarketplaceNightlySyncRepository.record(runId, differences.map((difference) => ({
                    ...row, externalId: observation.details.externalId, kind: 'conflict', ...difference,
                })));
                const baseline = listing.marketplaceSnapshot;
                const expected = baseline && typeof baseline === 'object' && !Array.isArray(baseline) ? baseline : {};
                if (Object.keys(observation.snapshot).some((field) => !Object.hasOwn(expected, field))) {
                    await MarketplaceNightlySyncRepository.initializeSnapshot(listing, { ...observation.snapshot, ...expected });
                }
            } catch (error) {
                if (error instanceof AppError && error.statusCode === 404) {
                    await MarketplaceNightlySyncRepository.record(runId, [{
                        ...row, kind: unmanagedLegacy ? 'legacy' : 'conflict', field: 'Dostępność oferty',
                        message: 'Powiązana oferta nie jest już dostępna w marketplace.',
                    }]);
                } else {
                    account.failed = true;
                    await this.recordFailure(runId, { ...row, field: unmanagedLegacy ? 'Odczyt statusu oferty' : 'Porównanie oferty' }, error);
                }
            }
        }
    }

    private static async reportUnlinkedOffers(runId: string, account: ConnectedAccount) {
        const unlinked = [...account.offers.values()].filter(({ externalReference }) => Boolean(externalReference?.trim()));
        for (let offset = 0; offset < unlinked.length; offset += 500) {
            const batch = unlinked.slice(offset, offset + 500);
            const skus = [...new Set(batch.flatMap(({ externalReference }) => externalReference?.trim() ? [externalReference.trim()] : []))];
            const products = await MarketplaceNightlySyncRepository.findProductsBySku(skus);
            const productsBySku = new Map<string, typeof products>();
            for (const product of products) {
                const matches = productsBySku.get(product.sku) ?? [];
                matches.push(product);
                productsBySku.set(product.sku, matches);
            }
            const rows = batch.flatMap(({ externalId, externalReference }): NightlySyncRow[] => {
                const sku = externalReference?.trim();
                const matches = sku ? productsBySku.get(sku) : undefined;
                if (!matches?.length) return [];
                return [{
                    kind: matches.every(({ isLegacy, isManagedByBehemot }) => isLegacy && !isManagedByBehemot) ? 'legacy' : 'conflict',
                    account: account.label, externalId, sku,
                    productId: matches.length === 1 ? matches[0].id : undefined,
                    field: 'Powiązanie oferty',
                    message: matches.length === 1 ? 'Oferta wskazuje istniejący produkt, ale nie jest z nim powiązana.'
                        : 'Sygnatura oferty pasuje do kilku produktów Behemota.',
                }];
            });
            await MarketplaceNightlySyncRepository.record(runId, rows);
        }
    }

    private static async recordFailure(runId: string, row: Omit<NightlySyncRow, 'kind'>, error: unknown) {
        appWinston.error(`Nightly marketplace synchronization failed for ${row.account} (${row.field ?? 'unknown step'})`, error);
        const message = error instanceof AppError ? error.message : 'Operacja nie powiodła się. Szczegóły zapisano w logu workera.';
        await MarketplaceNightlySyncRepository.record(runId, [{ ...row, kind: 'error', message }]);
    }
}
