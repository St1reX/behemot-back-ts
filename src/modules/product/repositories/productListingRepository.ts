import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { MarketplaceListingDraftSettings } from '../../marketplaceIntegrations/offers/types/offers.request.types';
import type { MarketplaceListingDraftResult } from '../../marketplaceIntegrations/offers/types/offers.types';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { prisma } from '../../../config/database';
import type { PendingListingUpdate, ProductDraftRetry, ProductDraftIntegration, ProductListingSyncJobData, ProductListingUpdate } from '../types/product.types';

function pendingListingDraft(listingId: string, attemptId: string): Prisma.ProductExternalListingWhereInput {
    // An unlinked draft stores its attempt in the snapshot column until a marketplace offer is available.
    const attempt = { marketplaceSnapshot: { path: ['draftCreation', 'attemptId'], equals: attemptId } };
    return {
        id: listingId, deletedAt: null, externalId: null, syncStatus: 'PENDING', product: { deletedAt: null },
        OR: attemptId === listingId ? [attempt, { marketplaceSnapshot: { equals: Prisma.DbNull } }] : [attempt],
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
                data: drafts.map(({ productFitmentId: _fitmentId, settings, ...draft }) => ({
                    ...draft, syncStatus: 'PENDING',
                    marketplaceSnapshot: { draftCreation: { attemptId: draft.id, settings, submissionStarted: false } },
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

    static findListingDraftSnapshot(productId: string, listingId: string) {
        return prisma.productExternalListing.findFirst({
            where: { id: listingId, productId, deletedAt: null, externalId: null },
            select: { marketplaceSnapshot: true, updatedAt: true },
        });
    }

    static reserveListingDraftRetry(productId: string, retry: ProductDraftRetry) {
        return prisma.$transaction(async (tx) => {
            const [locked] = await tx.$queryRaw<{ id: string }[]>`
                SELECT id FROM "Product" WHERE id = ${productId} AND "deletedAt" IS NULL
                    AND "deletionStartedAt" IS NULL AND NOT "isLegacy" AND "isManagedByBehemot" FOR UPDATE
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
                marketplaceSnapshot: { draftCreation: {
                    attemptId, settings, submissionStarted: retry.submissionStarted,
                    ...(retry.submittedSku === undefined ? {} : { submittedSku: retry.submittedSku }),
                } },
            },
        });
        return { listingId: listing.id, productId, attemptId, settings, submissionStarted: retry.submissionStarted, fitmentId: listing.fitments[0].productFitmentId };
    }

    static saveListingDraft(id: string, attemptId: string, version: number, draft: MarketplaceListingDraftResult, marketplaceSnapshot: Prisma.InputJsonObject) {
        const { error, ...data } = draft;
        return prisma.productExternalListing.updateMany({
            where: pendingListingDraft(id, attemptId),
            data: {
                ...data, syncStatus: error ? 'FAILED' : 'SYNCED', lastError: error ?? null,
                ...(!error && { marketplaceSnapshot, lastSyncedAt: new Date(), lastSyncedContentVersion: version }),
            },
        });
    }

    static saveDraftVerification(
        listingId: string, externalId: string, updatedAt: Date, version: number, snapshot: Prisma.InputJsonObject,
        error?: string, status: 'FAILED' | 'PENDING' = 'FAILED',
    ) {
        return prisma.productExternalListing.updateMany({
            where: {
                id: listingId, externalId, updatedAt, deletedAt: null, syncStatus: status, lastSyncedContentVersion: null,
                product: { deletedAt: null, deletionStartedAt: null, contentVersion: version, isLegacy: false, isManagedByBehemot: true },
                integration: { isEnabled: true, deletedAt: null },
            },
            data: error ? { syncStatus: 'FAILED', lastError: error, ...(status === 'PENDING' && { marketplaceSnapshot: snapshot }) } : {
                syncStatus: 'SYNCED', lastError: null, lastSyncedAt: new Date(), lastSyncedContentVersion: version,
                publicationStatus: 'INACTIVE', marketplaceSnapshot: snapshot,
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
            data: { marketplaceSnapshot: { draftCreation: {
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

    static findListingUpdate(productId: string, listingId: string) {
        return prisma.productExternalListing.findFirst({
            where: { id: listingId, productId, deletedAt: null, externalId: { not: null },
                product: { deletedAt: null, isLegacy: false, isManagedByBehemot: true } },
            select: { integrationId: true, syncStatus: true, marketplaceSnapshot: true, updatedAt: true,
                product: { select: { contentVersion: true, price: true } }, integration: { select: { name: true } } },
        });
    }

    static async reserveListingUpdates(
        tx: Prisma.TransactionClient, productId: string, contentVersion: number, updates: ProductListingUpdate[],
    ) {
        for (const { listingId, input, verifyDraft, attemptId } of updates) {
            const pendingUpdate = JSON.stringify({ attemptId, input, contentVersion, verifyDraft });
            const count = await tx.$executeRaw`
                UPDATE "ProductExternalListing" SET "syncStatus" = 'PENDING', "lastError" = NULL, "updatedAt" = CURRENT_TIMESTAMP,
                    "marketplaceSnapshot" = COALESCE("marketplaceSnapshot", '{}'::jsonb) || jsonb_build_object('pendingUpdate', ${pendingUpdate}::jsonb)
                WHERE id = ${listingId} AND "productId" = ${productId} AND "externalId" IS NOT NULL AND "deletedAt" IS NULL
                    AND "syncStatus" <> 'PENDING'`;
            if (!count) throw new AppError(ErrorNames.CONFLICT, 409, 'Oferta jest niedostępna lub trwa jej synchronizacja.');
        }
    }

    static savePendingListingUpdate(
        tx: Prisma.TransactionClient, productId: string, listingId: string,
        listing: { updatedAt: Date; marketplaceSnapshot: Prisma.JsonValue }, update: PendingListingUpdate,
    ) {
        const snapshot = listing.marketplaceSnapshot;
        if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return { count: 0 };
        return tx.productExternalListing.updateMany({
            where: { id: listingId, productId, updatedAt: listing.updatedAt, deletedAt: null, syncStatus: 'FAILED',
                product: { contentVersion: update.contentVersion }, integration: { isEnabled: true, deletedAt: null } },
            data: { syncStatus: 'PENDING', lastError: null, marketplaceSnapshot: { ...snapshot, pendingUpdate: update } },
        });
    }

    private static listingUpdateCondition({ listingId, contentVersion, attemptId }: ProductListingSyncJobData) {
        return Prisma.sql`(id = ${listingId}
            AND "marketplaceSnapshot" #>> '{pendingUpdate,contentVersion}' = ${String(contentVersion)}
            AND "marketplaceSnapshot" #>> '{pendingUpdate,attemptId}' IS NOT DISTINCT FROM ${attemptId ?? null}::text)`;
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
                "lastSyncedAt" = CURRENT_TIMESTAMP, "lastSyncedContentVersion" = ${job.contentVersion},
                "marketplaceSnapshot" = "marketplaceSnapshot" - 'pendingUpdate'
            WHERE "deletedAt" IS NULL AND "syncStatus" = 'PENDING' AND ${this.listingUpdateCondition(job)}`;
    }
}
