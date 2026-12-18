import type { Prisma } from '@prisma/client';
import { prisma } from '../../../../config/database';
import { ACTIONS } from '../../../../shared/constants/actions';
import { ENTITIES } from '../../../../shared/constants/entities';
import { nightlySyncRowSchema, type NightlySyncRow } from '../types/nightlySync.types';

const systemActor = 'marketplace-nightly-sync';

export class MarketplaceNightlySyncRepository {
    static findAccounts() {
        return prisma.marketplaceIntegration.findMany({
            where: { deletedAt: null, isEnabled: true },
            select: { id: true, name: true, channel: true, market: true },
            orderBy: { id: 'asc' },
        });
    }

    static findProductsBySku(skus: string[]) {
        return prisma.product.findMany({
            where: { sku: { in: skus }, deletedAt: null },
            select: { id: true, sku: true, isLegacy: true, isManagedByBehemot: true },
        });
    }

    static async record(runId: string, rows: NightlySyncRow[], tx: Prisma.TransactionClient = prisma) {
        for (let offset = 0; offset < rows.length; offset += 500) {
            await tx.log.createMany({
                data: rows.slice(offset, offset + 500).map((row) => ({
                    userId: systemActor,
                    requestId: runId,
                    entityName: row.productId ? ENTITIES.PRODUCT : ENTITIES.INTEGRATION,
                    entityId: row.productId ?? row.account,
                    action: ACTIONS.UPDATE,
                    operationStatus: row.kind === 'error' || row.kind === 'conflict' ? 'FAILED' : 'SUCCESS',
                    comment: row.message ?? row.field ?? null,
                    dataAfter: {
                        ...row,
                        before: row.before && row.before.length > 32_767 ? `${row.before.slice(0, 32_764)}…` : row.before,
                        after: row.after && row.after.length > 32_767 ? `${row.after.slice(0, 32_764)}…` : row.after,
                    },
                })),
            });
        }
    }

    static async reportRows(runId: string) {
        const logs = await prisma.log.findMany({
            where: { userId: systemActor, requestId: runId },
            select: { dataAfter: true },
            orderBy: { createdAt: 'asc' },
        });
        const rows = new Map<string, NightlySyncRow>();
        for (const { dataAfter } of logs) {
            const row = nightlySyncRowSchema.parse(dataAfter);
            rows.set(JSON.stringify(row), row);
        }
        return [...rows.values()];
    }

    static initializeSnapshot(listing: { id: string; updatedAt: Date }, snapshot: Prisma.InputJsonObject) {
        return prisma.productExternalListing.updateMany({
            where: {
                id: listing.id, updatedAt: listing.updatedAt, deletedAt: null,
                product: { deletedAt: null, OR: [{ isLegacy: false }, { isManagedByBehemot: true }] },
                integration: { deletedAt: null, isEnabled: true },
            },
            data: { marketplaceSnapshot: snapshot },
        });
    }

    static listingIsCurrent(listing: { id: string; updatedAt: Date }, product: { updatedAt: Date }) {
        return prisma.productExternalListing.findFirst({
            where: {
                id: listing.id, updatedAt: listing.updatedAt, deletedAt: null,
                product: { updatedAt: product.updatedAt, deletedAt: null },
                integration: { deletedAt: null, isEnabled: true },
            },
            select: { id: true },
        });
    }
}
