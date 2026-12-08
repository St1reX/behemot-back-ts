import { Prisma } from '@prisma/client';
import type { ListingPublicationStatus, MarketplaceIntegrationChannel } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ACTIONS } from '../../../../shared/constants/actions';
import { ENTITIES } from '../../../../shared/constants/entities';
import { prisma } from '../../../../config/database';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import type { MarketplaceListingsPage, MarketplaceListingsSyncCounts, MarketplaceListingsSyncIssue } from '../types/offers.types';

export class MarketplaceOffersRepository {
    static updatePublicationStatus(integrationId: string, listingId: string, externalId: string, publicationStatus: ListingPublicationStatus) {
        return prisma.productExternalListing.updateMany({
            where: { id: listingId, integrationId, externalId, publicationStatus: { not: publicationStatus }, deletedAt: null, product: { deletedAt: null }, integration: { deletedAt: null } },
            data: { publicationStatus },
        });
    }

    static findLinkedListing(integrationId: string, listingId: string) {
        return prisma.productExternalListing.findFirst({
            where: { id: listingId, integrationId, deletedAt: null, product: { deletedAt: null }, integration: { deletedAt: null } },
            select: { externalId: true, channel: true },
        });
    }

    static linkListings(integrationId: string, channel: MarketplaceIntegrationChannel, listings: MarketplaceListingsPage['listings'], userId: string, importedAt: Date) {
        return prisma.$transaction(async (tx) => {
            // Serialize writes with account deletion and reconnection, without holding a transaction during API calls.
            const integrations = await tx.$queryRaw<{ id: string; channel: MarketplaceIntegrationChannel }[]>`
                SELECT id, channel FROM "MarketplaceIntegration"
                WHERE id = ${integrationId} AND "deletedAt" IS NULL AND "isEnabled" = true
                FOR UPDATE`;
            if (!integrations.length || integrations[0].channel !== channel) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Integracja została usunięta lub wyłączona. Przerwano synchronizację.');
            }

            const references = [...new Set(listings.map((listing) => listing.externalReference?.trim()).filter((sku): sku is string => Boolean(sku)))];
            const products = references.length ? await tx.$queryRaw<{ id: string; sku: string; deletedAt: Date | null }[]>`
                SELECT id, sku, "deletedAt" FROM "Product" WHERE sku IN (${Prisma.join(references)}) ORDER BY id FOR SHARE` : [];
            const productsBySku = new Map<string, typeof products>();
            for (const product of products) {
                const matches = productsBySku.get(product.sku) ?? [];
                matches.push(product);
                productsBySku.set(product.sku, matches);
            }
            const existing = await tx.productExternalListing.findMany({
                where: { integrationId, channel, externalId: { in: listings.map((listing) => listing.externalId) } },
                select: {
                    id: true, externalId: true, externalUrl: true, publicationStatus: true, lastImportedAt: true,
                    deletedAt: true, product: { select: { id: true, deletedAt: true } },
                },
            });
            const existingByExternalId = new Map(existing.map((listing) => [listing.externalId, listing]));
            const counts: MarketplaceListingsSyncCounts = { created: 0, existing: 0, missingSku: 0, unmatched: 0, conflict: 0 };
            const issues: MarketplaceListingsSyncIssue[] = [];
            const creates: Prisma.ProductExternalListingCreateManyInput[] = [];
            const logs: Prisma.LogCreateManyInput[] = [];

            for (const listing of listings) {
                const sku = listing.externalReference?.trim() || null;
                const linked = existingByExternalId.get(listing.externalId);
                const matches = sku ? productsBySku.get(sku) ?? [] : [];
                const metadata = { externalUrl: listing.externalUrl, publicationStatus: listing.publicationStatus, lastImportedAt: importedAt };
                const snapshot = {
                    integrationId, externalId: listing.externalId, externalUrl: listing.externalUrl,
                    publicationStatus: listing.publicationStatus, lastImportedAt: importedAt.toISOString(),
                };
                let issue: string | undefined;
                if (linked) {
                    if (linked.deletedAt || linked.product.deletedAt) {
                        counts.conflict++;
                        issue = 'Istniejące powiązanie lub jego produkt zostały usunięte.';
                    } else if (matches.some((product) => product.id !== linked.product.id && !product.deletedAt)) {
                        counts.conflict++;
                        issue = 'Sygnatura wskazuje inny produkt niż istniejące powiązanie. Nie zmieniono powiązania.';
                    } else {
                        const shouldRefresh = !linked.lastImportedAt || linked.lastImportedAt.getTime() <= importedAt.getTime();
                        if (shouldRefresh) {
                            await tx.productExternalListing.update({ where: { id: linked.id, deletedAt: null }, data: metadata });
                        }
                        // The import date changes on every read; audit changes to the offer data only.
                        if (shouldRefresh && (linked.externalUrl !== listing.externalUrl || linked.publicationStatus !== listing.publicationStatus)) {
                            logs.push({
                                userId, entityName: ENTITIES.PRODUCT, entityId: linked.product.id,
                                action: ACTIONS.UPDATE, operationStatus: 'SUCCESS',
                                comment: `Odświeżono dane oferty ${channel} powiązanej z produktem.`,
                                dataBefore: { externalListing: {
                                    id: linked.id, integrationId, externalId: listing.externalId,
                                    externalUrl: linked.externalUrl, publicationStatus: linked.publicationStatus,
                                    lastImportedAt: linked.lastImportedAt?.toISOString() ?? null,
                                } },
                                dataAfter: { externalListing: { id: linked.id, ...snapshot } },
                            });
                        }
                        counts.existing++;
                    }
                } else if (!sku) {
                    counts.missingSku++;
                    issue = 'Oferta nie ma sygnatury SKU.';
                } else if (matches.length === 0) {
                    counts.unmatched++;
                    issue = 'Nie znaleziono produktu z tym SKU.';
                } else if (matches.length !== 1 || matches[0].deletedAt) {
                    counts.conflict++;
                    issue = 'SKU jest niejednoznaczne lub wskazuje usunięty produkt.';
                } else {
                    const id = randomUUID();
                    creates.push({
                        id, productId: matches[0].id, integrationId, channel, externalId: listing.externalId,
                        syncStatus: 'SYNCED', lastSyncedContentVersion: null, ...metadata,
                    });
                    logs.push({
                        userId, entityName: ENTITIES.PRODUCT, entityId: matches[0].id,
                        action: ACTIONS.UPDATE, operationStatus: 'SUCCESS',
                        comment: `Powiązano istniejącą ofertę ${channel} z produktem po SKU.`,
                        dataBefore: { externalListing: null },
                        dataAfter: { externalListing: { id, ...snapshot, syncStatus: 'SYNCED', lastSyncedContentVersion: null } },
                    });
                    counts.created++;
                }
                if (issue && issues.length < 20) issues.push({ externalId: listing.externalId, sku, message: issue });
            }

            if (creates.length) {
                await tx.productExternalListing.createMany({ data: creates });
            }
            if (logs.length) await tx.log.createMany({ data: logs });
            return { counts, issues };
        }, { timeout: 15_000 });
    }
}
