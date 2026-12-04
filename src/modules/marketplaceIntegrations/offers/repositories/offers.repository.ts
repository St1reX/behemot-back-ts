import { Prisma } from '@prisma/client';
import type { MarketplaceIntegrationChannel } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ACTIONS } from '../../../../shared/constants/actions';
import { ENTITIES } from '../../../../shared/constants/entities';
import { prisma } from '../../../../config/database';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import type { MarketplaceListingsPage, MarketplaceListingsSyncCounts, MarketplaceListingsSyncIssue } from '../types/offers.types';

export class MarketplaceOffersRepository {
    static linkListings(integrationId: string, channel: MarketplaceIntegrationChannel, listings: MarketplaceListingsPage['listings'], userId: string) {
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
                select: { externalId: true, deletedAt: true, product: { select: { id: true, deletedAt: true } } },
            });
            const existingByExternalId = new Map(existing.map((listing) => [listing.externalId, listing]));
            const counts: MarketplaceListingsSyncCounts = { created: 0, existing: 0, missingSku: 0, unmatched: 0, conflict: 0 };
            const issues: MarketplaceListingsSyncIssue[] = [];
            const creates: { id: string; productId: string; integrationId: string; channel: MarketplaceIntegrationChannel; externalId: string }[] = [];

            for (const listing of listings) {
                const sku = listing.externalReference?.trim() || null;
                const linked = existingByExternalId.get(listing.externalId);
                const matches = sku ? productsBySku.get(sku) ?? [] : [];
                let issue: string | undefined;
                if (linked) {
                    if (linked.deletedAt || linked.product.deletedAt) {
                        counts.conflict++;
                        issue = 'Istniejące powiązanie lub jego produkt zostały usunięte.';
                    } else if (matches.some((product) => product.id !== linked.product.id && !product.deletedAt)) {
                        counts.conflict++;
                        issue = 'Sygnatura wskazuje inny produkt niż istniejące powiązanie. Nie zmieniono powiązania.';
                    } else {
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
                    creates.push({ id: randomUUID(), productId: matches[0].id, integrationId, channel, externalId: listing.externalId });
                    counts.created++;
                }
                if (issue && issues.length < 20) issues.push({ externalId: listing.externalId, sku, message: issue });
            }

            if (creates.length) {
                await tx.productExternalListing.createMany({ data: creates });
                await tx.log.createMany({ data: creates.map((listing) => ({
                    userId, entityName: ENTITIES.PRODUCT, entityId: listing.productId, action: ACTIONS.UPDATE, operationStatus: 'SUCCESS',
                    comment: `Powiązano istniejącą ofertę ${channel} z produktem po SKU.`,
                    dataBefore: { externalListing: null },
                    dataAfter: { externalListing: { id: listing.id, integrationId, externalId: listing.externalId } },
                })) });
            }
            return { counts, issues };
        }, { timeout: 15_000 });
    }
}
