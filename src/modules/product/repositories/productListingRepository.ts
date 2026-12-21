import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { MarketplaceListingDraftSettings } from '../../marketplaceIntegrations/offers/types/offers.request.types';
import type { MarketplaceListingDraftResult } from '../../marketplaceIntegrations/offers/types/offers.types';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { prisma } from '../../../config/database';
import type { PendingListingUpdate, ProductDraftRetry, ProductDraftIntegration, ProductListingSyncJobData, ProductListingUpdate } from '../types/product.types';

function pendingListingDraft(listingId: string, attemptId: string): Prisma.ProductExternalListingWhereInput {
    const attempt = { pendingOperation: { path: ['draftCreation', 'attemptId'], equals: attemptId } };
    return {
        id: listingId, deletedAt: null, externalId: null, syncStatus: 'PENDING', product: { deletedAt: null },
        OR: attemptId === listingId ? [attempt, { pendingOperation: { equals: Prisma.DbNull } }] : [attempt],
    };
}

export class ProductListingRepository {
    static async reserveDrafts(
        tx: Prisma.TransactionClient, productId: string, draftFitments: { id: string }[], integrations: ProductDraftIntegration[],
    ) {
        const drafts = draftFitments.flatMap((fitment) => integrations.map(({ id, channel, settings }) => ({
            id: randomUUID(), productId, integrationId: id, channel, productFitmentId: fitment.id, settings,
        })));
        if (drafts.length) {
            await tx.productExternalListing.createMany({
                data: drafts.map(({ productFitmentId: _fitmentId, channel: _channel, settings, ...draft }) => ({
                    ...draft, syncStatus: 'PENDING',
                    pendingOperation: { draftCreation: { attemptId: draft.id, settings, submissionStarted: false } },
                })),
            });
            await tx.productExternalListingFitment.createMany({
                data: drafts.map(({ id, productFitmentId }) => ({ externalListingId: id, productFitmentId })),
            });
        }
        return drafts;
    }

    static findDraftIntegrations(ids?: string[]) {
        return prisma.marketplaceIntegration.findMany({
            where: { id: ids ? { in: ids } : undefined, deletedAt: null, isEnabled: true, channel: { in: ['ALLEGRO', 'ERLI', 'EMAG'] } },
            select: { id: true, channel: true, name: true, publicationDefaults: true },
        });
    }

    static findPendingDraft(productId: string, listingId: string) {
        return prisma.productExternalListing.findFirst({
            where: { id: listingId, productId, deletedAt: null, externalId: null },
            select: { pendingOperation: true, updatedAt: true },
        });
    }

    static reserveListingDraftRetry(productId: string, retry: ProductDraftRetry) {
        return prisma.$transaction(async (tx) => {
            const [locked] = await tx.$queryRaw<{ id: string }[]>`
                SELECT id FROM "Product" WHERE id = ${productId} AND "deletedAt" IS NULL
                    AND "deletionStartedAt" IS NULL AND NOT "isLegacy" FOR UPDATE
            `;
            if (!locked) throw new AppError(ErrorNames.CONFLICT, 409, 'Szkice można przygotować dla aktywnego produktu zarządzanego przez Behemota.');
            return this.reserveFailedDraft(tx, productId, retry);
        });
    }

    static async reserveFailedDraft(tx: Prisma.TransactionClient, productId: string, retry: ProductDraftRetry) {
        const { settings } = retry;
        const listing = await tx.productExternalListing.findFirst({
            where: {
                id: retry.listingId, productId, integrationId: settings.integrationId, deletedAt: null,
                externalId: null, syncStatus: 'FAILED', updatedAt: retry.updatedAt, integration: { isEnabled: true, deletedAt: null },
            },
            select: {
                id: true,
                fitments: { where: { deletedAt: null, productFitment: { deletedAt: null } }, select: { productFitmentId: true } },
            },
        });
        if (!listing || listing.fitments.length !== 1) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic nie jest dostępny do ponowienia. Odśwież produkt.');
        }
        const attemptId = randomUUID();
        await tx.productExternalListing.update({
            where: { id: listing.id },
            data: {
                syncStatus: 'PENDING', lastError: null,
                pendingOperation: { draftCreation: {
                    attemptId, settings, submissionStarted: retry.submissionStarted,
                    ...(retry.submittedSku === undefined ? {} : { submittedSku: retry.submittedSku }),
                } },
            },
        });
        return { listingId: listing.id, productId, attemptId, settings, submissionStarted: retry.submissionStarted, fitmentId: listing.fitments[0].productFitmentId };
    }

    static saveListingDraft(id: string, attemptId: string, draft: MarketplaceListingDraftResult) {
        const { error, ...data } = draft;
        return prisma.productExternalListing.updateMany({
            where: pendingListingDraft(id, attemptId),
            data: {
                ...data, syncStatus: error ? 'FAILED' : 'SYNCED', lastError: error ?? null,
                ...(!error && { pendingOperation: Prisma.DbNull, lastSyncedAt: new Date() }),
            },
        });
    }

    static saveDraftVerification(
        listingId: string, externalId: string, updatedAt: Date, version: number,
        error?: string, remaining?: Prisma.InputJsonObject,
    ) {
        return prisma.productExternalListing.updateMany({
            where: {
                id: listingId, externalId, updatedAt, deletedAt: null, syncStatus: remaining ? 'PENDING' : 'FAILED', lastSyncedAt: null,
                product: { deletedAt: null, deletionStartedAt: null, version, isLegacy: false },
                integration: { isEnabled: true, deletedAt: null },
            },
            data: error ? { syncStatus: 'FAILED', lastError: error, ...(remaining && { pendingOperation: remaining }) } : {
                syncStatus: 'SYNCED', lastError: null, lastSyncedAt: new Date(),
                publicationStatus: 'INACTIVE', pendingOperation: Prisma.DbNull,
            },
        });
    }

    static isListingDraftActive(id: string, attemptId: string) {
        return prisma.productExternalListing.findFirst({
            where: pendingListingDraft(id, attemptId),
            select: { id: true },
        });
    }

    static recordListingDraftSubmission(id: string, attemptId: string, settings: MarketplaceListingDraftSettings, submittedSku: string | null) {
        return prisma.productExternalListing.updateMany({
            where: { ...pendingListingDraft(id, attemptId), integration: { deletedAt: null, isEnabled: true } },
            data: { pendingOperation: { draftCreation: {
                attemptId, settings, submissionStarted: submittedSku !== null,
                ...(submittedSku === null ? {} : { submittedSku }),
            } } },
        });
    }

    static failListingDrafts(drafts: { listingId: string; attemptId?: string }[], lastError: string) {
        return prisma.productExternalListing.updateMany({
            where: { OR: drafts.map(({ listingId, attemptId }) => pendingListingDraft(listingId, attemptId ?? listingId)) },
            data: { syncStatus: 'FAILED', lastError },
        });
    }

    static markAbandonedListingDraft(listingId: string, attemptId: string, updatedAt: Date) {
        return prisma.productExternalListing.updateMany({
            where: { ...pendingListingDraft(listingId, attemptId), updatedAt },
            data: { syncStatus: 'FAILED', lastError: 'Nie ukończono zadania przygotowania szkicu.' },
        });
    }

    static markAbandonedListingUpdate(productId: string, listingId: string, updatedAt: Date, attemptId?: string) {
        return prisma.productExternalListing.updateManyAndReturn({
            where: {
                id: listingId, productId, updatedAt, deletedAt: null, syncStatus: 'PENDING', externalId: { not: null },
                ...(attemptId && { pendingOperation: { path: ['pendingUpdate', 'attemptId'], equals: attemptId } }),
                product: { deletedAt: null, deletionStartedAt: null, isLegacy: false },
            },
            data: { syncStatus: 'FAILED', lastError: 'Nie ukończono zadania aktualizacji oferty.' },
            select: { updatedAt: true },
        });
    }

    static findListingUpdate(productId: string, listingId: string) {
        return prisma.productExternalListing.findFirst({
            where: { id: listingId, productId, deletedAt: null, externalId: { not: null },
                product: { deletedAt: null, isLegacy: false } },
            select: { integrationId: true, syncStatus: true, pendingOperation: true, updatedAt: true,
                product: { select: { version: true, price: true } }, integration: { select: { name: true } } },
        });
    }

    static async reserveListingUpdates(
        tx: Prisma.TransactionClient, productId: string, version: number, updates: ProductListingUpdate[],
    ) {
        for (const { listingId, input, attemptId } of updates) {
            const pendingUpdate = JSON.stringify({ attemptId, input, version });
            const count = await tx.$executeRaw`
                UPDATE "ProductExternalListing" SET "syncStatus" = 'PENDING', "lastError" = NULL, "updatedAt" = CURRENT_TIMESTAMP,
                    "pendingOperation" = COALESCE("pendingOperation", '{}'::jsonb) || jsonb_build_object('pendingUpdate', ${pendingUpdate}::jsonb)
                WHERE id = ${listingId} AND "productId" = ${productId} AND "externalId" IS NOT NULL AND "deletedAt" IS NULL
                    AND "syncStatus" <> 'PENDING'`;
            if (!count) throw new AppError(ErrorNames.CONFLICT, 409, 'Oferta jest niedostępna lub trwa jej synchronizacja.');
        }
    }

    static savePendingListingUpdate(
        tx: Prisma.TransactionClient, productId: string, listingId: string,
        listing: { updatedAt: Date; pendingOperation: Prisma.JsonValue }, update: PendingListingUpdate,
    ) {
        const operation = listing.pendingOperation;
        if (!operation || typeof operation !== 'object' || Array.isArray(operation)) return { count: 0 };
        return tx.productExternalListing.updateMany({
            where: { id: listingId, productId, updatedAt: listing.updatedAt, deletedAt: null, syncStatus: 'FAILED',
                product: { version: update.version }, integration: { isEnabled: true, deletedAt: null } },
            data: { syncStatus: 'PENDING', lastError: null, pendingOperation: { ...operation, pendingUpdate: update } },
        });
    }

    private static listingUpdateCondition({ listingId, contentVersion: version, attemptId }: ProductListingSyncJobData) {
        return Prisma.sql`(id = ${listingId}
            AND "pendingOperation" #>> '{pendingUpdate,version}' = ${String(version)}
            AND "pendingOperation" #>> '{pendingUpdate,attemptId}' IS NOT DISTINCT FROM ${attemptId ?? null}::text)`;
    }

    static failListingUpdates(updates: ProductListingSyncJobData[], lastError: string) {
        return prisma.$executeRaw`
            UPDATE "ProductExternalListing" SET "syncStatus" = 'FAILED', "lastError" = ${lastError}, "updatedAt" = CURRENT_TIMESTAMP
            WHERE "deletedAt" IS NULL AND "externalId" IS NOT NULL AND "syncStatus" = 'PENDING'
                AND (${Prisma.join(updates.map(this.listingUpdateCondition), ' OR ')})`;
    }

    static confirmListingUpdate(job: ProductListingSyncJobData) {
        return prisma.$executeRaw`
            UPDATE "ProductExternalListing" SET "syncStatus" = 'SYNCED', "lastError" = NULL, "updatedAt" = CURRENT_TIMESTAMP,
                "lastSyncedAt" = CURRENT_TIMESTAMP, "pendingOperation" = NULL
            WHERE "deletedAt" IS NULL AND "syncStatus" = 'PENDING' AND ${this.listingUpdateCondition(job)}`;
    }
}
