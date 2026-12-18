import { setTimeout as delay } from 'node:timers/promises';
import { appWinston } from '../../../../config/logger/appWinston';
import { AppError } from '../../../../errors/errorHandler';
import { ProductRepository } from '../../../product/repositories/productRepository';
import type { MarketplaceListingsPage } from '../../offers/types/offers.types';
import { getListingCategoryCatalogueScope, loadListingCategoryCatalogue } from '../../providers/listingCategoryCatalogue';
import { buildMarketplaceConnectionContext, loadOffersIntegration } from '../../providers/marketplaceConnection';
import { collectLegacyChanges, compareManagedListing, type NightlyListingObservation } from './nightlyListingChanges';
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
        const legacy = product.isLegacy && !product.isManagedByBehemot;
        const observations: NightlyListingObservation[] = [];

        for (const listing of product.externalListings) {
            const account = accounts.get(listing.integrationId);
            if (!account || !listing.externalId) continue;
            const { externalId } = listing;
            const { adapter, context, label } = account;
            const row = { account: label, productId: product.id, sku: product.sku, externalId };
            const remote = account.offers.get(externalId);
            account.offers.delete(externalId);
            const readDetails = adapter.getListingDetails;
            if (!readDetails && !adapter.getListingDetailsForSync) {
                account.failed = true;
                await MarketplaceNightlySyncRepository.record(runId, [{
                    ...row, kind: 'error', field: 'Odczyt oferty', message: 'Integracja nie udostępnia szczegółów ofert.',
                }]);
                continue;
            }

            try {
                const readForSync = adapter.getListingDetailsForSync;
                const observation = await readWithRateLimitRetry(async (): Promise<NightlyListingObservation> => {
                    const result = readForSync
                        ? await readForSync.call(adapter, context, externalId)
                        : readDetails && { details: await readDetails.call(adapter, context, externalId), contentLanguage: undefined };
                    if (!result) throw new Error('Missing marketplace details reader');
                    return { ...result, listing, remote, snapshot: marketplaceListingSnapshot(result.details), account: label };
                });
                if (legacy) {
                    if (await this.refreshLegacyListing(runId, product, observation)) observations.push(observation);
                } else {
                    if (!await MarketplaceNightlySyncRepository.listingIsCurrent(listing, product)) {
                        await MarketplaceNightlySyncRepository.record(runId, [{
                            ...row, kind: 'conflict', message: 'Produkt lub oferta zmieniły się podczas odczytu. Porównanie pominięto.',
                        }]);
                        continue;
                    }
                    const differences = compareManagedListing(product, observation);
                    await MarketplaceNightlySyncRepository.record(runId, differences);
                    const baseline = listing.marketplaceSnapshot;
                    const expected = baseline && typeof baseline === 'object' && !Array.isArray(baseline) ? baseline : {};
                    if (Object.keys(observation.snapshot).some((field) => !Object.hasOwn(expected, field))) {
                        await MarketplaceNightlySyncRepository.initializeSnapshot(listing, { ...observation.snapshot, ...expected });
                    }
                }
            } catch (error) {
                if (error instanceof AppError && error.statusCode === 404) {
                    await MarketplaceNightlySyncRepository.record(runId, [{
                        ...row, kind: 'conflict', field: 'Dostępność oferty',
                        message: 'Powiązana oferta nie jest już dostępna w marketplace.',
                    }]);
                } else {
                    account.failed = true;
                    await this.recordFailure(runId, { ...row, field: 'Porównanie oferty' }, error);
                }
            }
        }

        if (!legacy || !observations.length) return;
        const { data, changes, conflicts } = collectLegacyChanges(product, observations);
        await MarketplaceNightlySyncRepository.record(runId, conflicts);
        if (!changes.length) return;

        if (observations.length !== product.externalListings.length) {
            await MarketplaceNightlySyncRepository.record(runId, changes.map((row) => ({
                ...row, kind: 'conflict', message: 'Nie wszystkie powiązane oferty były dostępne. Pominięto zapis danych produktu.',
            })));
            return;
        }

        const result = await MarketplaceNightlySyncRepository.applyLegacyChanges(runId, product, data, changes);
        if (result !== 'saved') {
            await MarketplaceNightlySyncRepository.record(runId, changes.map((row) => ({
                ...row, kind: 'conflict',
                message: result === 'sku-in-use' ? 'Docelowe SKU jest już przypisane do innego produktu. Pominięto zapis danych produktu.'
                    : 'Dane produktu zostały zmienione podczas synchronizacji. Pominięto zapis.',
            })));
        }
    }

    private static async refreshLegacyListing(runId: string, product: Product, observation: NightlyListingObservation) {
        const { listing, details, remote, account } = observation;
        const rows: NightlySyncRow[] = [];
        const row = { kind: 'legacy' as const, productId: product.id, sku: product.sku, externalId: details.externalId, account };
        const status = details.publicationStatus === 'UNKNOWN' ? listing.publicationStatus : details.publicationStatus;
        const url = remote?.externalUrl ?? listing.externalUrl;
        if (status !== listing.publicationStatus) rows.push({ ...row, field: 'Status publikacji', before: listing.publicationStatus, after: status });
        if (url !== listing.externalUrl) rows.push({ ...row, field: 'Adres oferty', before: listing.externalUrl, after: url });
        const saved = await MarketplaceNightlySyncRepository.refreshLegacyListing(runId, listing, {
            lastImportedAt: new Date(), publicationStatus: status, externalUrl: url,
        }, rows);
        if (!saved) await MarketplaceNightlySyncRepository.record(runId, [{
            ...row, kind: 'conflict', message: 'Powiązanie zmieniło się podczas synchronizacji. Pominięto zapis.',
        }]);
        return saved;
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
                    kind: 'conflict', account: account.label, externalId, sku,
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
