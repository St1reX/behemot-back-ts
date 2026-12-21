import { randomUUID } from 'node:crypto';
import { PRODUCT_OPERATION_TIMEOUT_MS } from '../constants/productOperations';
import { Prisma, type ListingPublicationStatus } from '@prisma/client';
import type { MarketplaceListingDraftSettings } from '../../marketplaceIntegrations/offers/types/offers.request.types';
import type { MarketplaceListingDeletionResult, MarketplaceListingDraftResult } from '../../marketplaceIntegrations/offers/types/offers.types';
import type { BolmaProductListing } from '../../bolma/types/bolma.product.types';
import type { BolmaProductUpdate } from '../../bolma/schemas/bolma.schema';
import type { ProductDraftRetry, ProductDraftIntegration, ProductListingSyncJobData, ProductListingUpdate, ProductUpdateOptions } from '../types/product.types';
import { PRODUCT_CONTENT_VERSIONS } from '../constants/productVersions';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { ProductListingTemplateRepository } from '../../productListingTemplate/repositories/productListingTemplateRepository';
import { validateProductFitments } from '../../productFitment/validateProductFitments';
import { prisma } from '../../../config/database';
import { CreateProductDTO, type PendingListingUpdate, UpdateProductDetailsDTO, UpdateProductDTO } from '../schemas/product.schema';

const productSelect = {
    id: true,
    isLegacy: true,
    isManagedByBehemot: true,
    contentVersion: true,
    deletionStartedAt: true,
    deletionError: true,
    bolmaSyncStatus: true,
    bolmaLastError: true,
    imagesUrls: true,
    descriptionImagesUrls: true,
    includePhotosInDescription: true,
    bolmaListings: {
        where: { deletedAt: null },
        select: {
            id: true, externalId: true, categoryId: true,
            fitments: { where: { deletedAt: null }, select: { productFitmentId: true } },
        },
    },
    price: true,
    quantity: true,
    customName: true,
    customSummary: true,
    customDescription: true,
    internalNote: true,
    side: true,
    weight: true,
    length: true,
    width: true,
    height: true,
    sku: true,
    ean: true,
    oem: true,
    warehouseLocation: true,
    warehouse: {
        select: {
            id: true,
            name: true,
        },
    },
    listingTemplate: {
        select: {
            id: true,
            name: true,
            titleTemplate: true,
            summaryTemplate: true,
            descriptionTemplate: true,
        },
    },
    department: {
        select: {
            id: true,
            name: true,
            shortcut: true,
        },
    },
    producer: {
        select: {
            id: true,
            name: true,
        },
    },
    productFitments: {
        where: {
            deletedAt: null,
            AND: [
                { OR: [{ carBrandId: null }, { carBrand: { deletedAt: null } }] },
                { OR: [{ carModelId: null }, { carModel: { deletedAt: null, carBrand: { deletedAt: null } } }] },
                { OR: [{ carGenerationId: null }, { carGeneration: { deletedAt: null, carModel: { deletedAt: null, carBrand: { deletedAt: null } } } }] },
            ],
        },
        select: {
            id: true,
            isPrimary: true,
            carBrand: { select: { id: true, name: true } },
            carModel: { select: { id: true, name: true, carBrand: { select: { id: true, name: true } } } },
            carGeneration: {
                select: {
                    id: true,
                    startProduction: true,
                    endProduction: true,
                    carModel: {
                        select: {
                            id: true,
                            name: true,
                            carBrand: {
                                select: {
                                    id: true,
                                    name: true,
                                },
                            },
                        },
                    },
                },
            },
        },
        orderBy: {
            isPrimary: 'desc' as const,
        },
    },
    externalListings: {
        where: { deletedAt: null },
        select: {
            id: true,
            integrationId: true,
            integration: { select: { id: true, name: true, isEnabled: true } },
            channel: true,
            externalId: true,
            externalUrl: true,
            publicationStatus: true,
            lastImportedAt: true,
            syncStatus: true,
            lastSyncedAt: true,
            lastError: true,
            lastSyncedContentVersion: true,
            fitments: { where: { deletedAt: null }, select: { productFitmentId: true } },
        },
    },
    createdAt: true,
    updatedAt: true,
};

const activeProductRelationsWhere = {
    AND: [
        { OR: [{ warehouseId: null }, { warehouse: { deletedAt: null } }] },
        { OR: [{ listingTemplateId: null }, { listingTemplate: { deletedAt: null } }] },
        { OR: [{ departmentId: null }, { department: { deletedAt: null } }] },
        { OR: [{ producerId: null }, { producer: { deletedAt: null } }] },
    ],
};

function pendingListingDraft(listingId: string, attemptId: string): Prisma.ProductExternalListingWhereInput {
    // An unlinked draft stores its attempt in the snapshot column until a marketplace offer is available.
    const attempt = { marketplaceSnapshot: { path: ['draftCreation', 'attemptId'], equals: attemptId } };
    return {
        id: listingId, deletedAt: null, externalId: null, syncStatus: 'PENDING', product: { deletedAt: null },
        OR: attemptId === listingId ? [attempt, { marketplaceSnapshot: { equals: Prisma.DbNull } }] : [attempt],
    };
}

export class ProductRepository {
    static findAll() {
        return prisma.product.findMany({
            where: {
                deletedAt: null,
                ...activeProductRelationsWhere,
            },
            select: productSelect,
            orderBy: {
                createdAt: 'desc',
            },
        });
    }

    static findForNightlyOfferSync(afterId?: string) {
        const activeListings = {
            deletedAt: null, externalId: { not: null }, syncStatus: { not: 'PENDING' as const },
            integration: { deletedAt: null, isEnabled: true },
        };
        return prisma.product.findMany({
            where: {
                deletedAt: null, deletionStartedAt: null, id: afterId ? { gt: afterId } : undefined,
                externalListings: { some: activeListings },
            },
            select: {
                ...productSelect,
                externalListings: {
                    where: activeListings,
                    select: { ...productSelect.externalListings.select, updatedAt: true, marketplaceSnapshot: true },
                },
            },
            orderBy: { id: 'asc' },
            take: 100,
        });
    }

    static findById(productId: string) {
        return prisma.product.findFirst({
            where: {
                id: productId,
                deletedAt: null,
                ...activeProductRelationsWhere,
            },
            select: {
                ...productSelect,
                bolmaPendingUpdate: true,
                externalListings: {
                    ...productSelect.externalListings,
                    select: { ...productSelect.externalListings.select, marketplaceSnapshot: true, updatedAt: true },
                },
            },
        });
    }

    static create(
        productData: CreateProductDTO,
        integrations: ProductDraftIntegration[] = [],
        bolmaListings: BolmaProductListing[] = [],
    ) {
        return prisma.$transaction(async (tx) => {
            const { productFitments, ...data } = productData;
            await ProductListingTemplateRepository.lockForAssignment(tx, data.listingTemplateId, data.departmentId);
            const fitments = await validateProductFitments(tx, productFitments ?? []);
            const product = await tx.product.create({
                data: {
                    ...data, isLegacy: false, isManagedByBehemot: data.isManagedByBehemot ?? true,
                    bolmaSyncStatus: bolmaListings.length ? 'SYNCED' : null,
                    contentVersion: PRODUCT_CONTENT_VERSIONS.INITIAL,
                    productFitments: { create: fitments.map(({ id: _id, ...fitment }) => fitment) },
                },
                select: productSelect,
            });
            return this.reserveListings(tx, product, product.productFitments, integrations, bolmaListings);
        });
    }

    private static async reserveListings(
        tx: Prisma.TransactionClient, product: Prisma.ProductGetPayload<{ select: typeof productSelect }>,
        draftFitments: { id: string }[], integrations: ProductDraftIntegration[], bolmaListings: BolmaProductListing[],
    ) {
        if (bolmaListings.length) {
            const listings = bolmaListings.map(({ externalId, categoryId, carModelId, carGenerationId }) => {
                const fitment = product.productFitments.find(({ carModel, carGeneration }) =>
                    carModel?.id === carModelId && (carGeneration?.id ?? null) === carGenerationId);
                if (!fitment) throw new AppError(ErrorNames.CONFLICT, 409, 'Nie znaleziono dopasowania produktu dla wpisu Bolmy.');
                return { id: randomUUID(), productId: product.id, externalId, categoryId, productFitmentId: fitment.id };
            });
            await tx.productBolmaListing.createMany({
                data: listings.map(({ productFitmentId: _, ...listing }) => listing),
            });
            await tx.productBolmaListingFitment.createMany({
                data: listings.map(({ id, productFitmentId }) => ({ bolmaListingId: id, productFitmentId })),
            });
        }
        const drafts = draftFitments.flatMap((fitment) => integrations.map(({ id, channel, settings }) => ({
            id: randomUUID(), productId: product.id, integrationId: id, channel, productFitmentId: fitment.id, settings,
        })));
        if (!drafts.length && !bolmaListings.length) return { product, drafts };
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
        return { product: await tx.product.findUniqueOrThrow({ where: { id: product.id }, select: productSelect }), drafts };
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

    private static async reserveFailedDraft(tx: Prisma.TransactionClient, productId: string, retry: ProductDraftRetry) {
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

    static update(
        productId: string,
        contentVersion: number,
        data: Omit<UpdateProductDTO, 'productFitments'> | UpdateProductDetailsDTO,
        { productFitments, conflictId, failedListings, draftRetries = [], bolmaUpdate, integrations = [], bolmaListings = [] }:
            ProductUpdateOptions & { bolmaUpdate?: BolmaProductUpdate; bolmaListings?: BolmaProductListing[] },
        prepareUpdates: (product: Prisma.ProductGetPayload<{ select: typeof productSelect }>) => ProductListingUpdate[],
    ) {
        return prisma.$transaction(async (tx) => {
            const [current] = await tx.$queryRaw<{ contentVersion: number; managed: boolean }[]>`
                SELECT "contentVersion", ("isManagedByBehemot" AND NOT "isLegacy") AS managed FROM "Product"
                WHERE id = ${productId} AND "deletedAt" IS NULL
                    AND "deletionStartedAt" IS NULL AND ("isLegacy" OR NOT "isManagedByBehemot" OR "bolmaSyncStatus" IS NULL OR "bolmaSyncStatus" = 'SYNCED'
                        OR ("bolmaSyncStatus" = 'FAILED' AND ${Boolean(failedListings && bolmaUpdate)}))
                FOR UPDATE`;
            if (!current || (current.managed && current.contentVersion !== contentVersion) || (conflictId && !current.managed)) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Produkt zmienił się. Odśwież dane.');
            }
            if (current.managed) {
                const blocked = await tx.$queryRaw<{ id: string; syncStatus: string; updatedAt: Date }[]>`
                    SELECT id, "syncStatus", "updatedAt" FROM "ProductExternalListing"
                    WHERE "productId" = ${productId} AND "deletedAt" IS NULL AND "syncStatus" IN ('FAILED', 'PENDING') FOR UPDATE`;
                const changed = failedListings
                    ? blocked.length !== failedListings.size || blocked.some(({ id, updatedAt }) => failedListings.get(id)?.getTime() !== updatedAt.getTime())
                    : conflictId ? !blocked.some(({ id }) => id === conflictId) : blocked.length > 0;
                if (changed || blocked.some(({ syncStatus }) => syncStatus === 'PENDING')) {
                    throw new AppError(ErrorNames.CONFLICT, 409, 'Stan synchronizacji ofert zmienił się. Odśwież produkt.');
                }
            }
            if ('listingTemplateId' in data) {
                await ProductListingTemplateRepository.lockForAssignment(tx, data.listingTemplateId, data.departmentId);
            }
            const addedFitments: { id: string }[] = [];
            if (productFitments !== undefined) {
                const fitments = await validateProductFitments(tx, productFitments);
                const existing = await tx.productFitment.findMany({
                    where: { productId, deletedAt: null },
                    select: { id: true, carBrandId: true, carModelId: true, carGenerationId: true },
                });
                if (fitments.some((fitment) => fitment.id && !existing.some((item) => item.id === fitment.id))) {
                    throw new AppError(ErrorNames.CONFLICT, 409, 'Dopasowanie nie należy do produktu lub zostało usunięte. Odśwież dane.');
                }
                const removedIds = existing.filter((item) => !fitments.some((fitment) => fitment.id === item.id)).map((item) => item.id);
                const replaced = existing.some((item) => fitments.some((fitment) => fitment.id === item.id && (
                    fitment.carBrandId !== item.carBrandId || fitment.carModelId !== item.carModelId || fitment.carGenerationId !== item.carGenerationId
                )));
                if (removedIds.length > 0 || replaced) {
                    const product = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: { isLegacy: true, isManagedByBehemot: true } });
                    if (product.isManagedByBehemot && !product.isLegacy) {
                        throw new AppError(ErrorNames.CONFLICT, 409, 'W edycji produktu zarządzanego przez Behemota można tylko dodawać dopasowania. Odśwież dane.');
                    }
                }
                const linked = await tx.productExternalListingFitment.count({ where: {
                    productFitmentId: { in: removedIds }, deletedAt: null, externalListing: { deletedAt: null },
                } });
                if (linked) throw new AppError(ErrorNames.CONFLICT, 409, 'Nie można usunąć dopasowania powiązanego z ofertą zewnętrzną.');
                if (removedIds.length) {
                    const deletedAt = new Date();
                    await tx.productBolmaListingFitment.updateMany({
                        where: { productFitmentId: { in: removedIds }, deletedAt: null }, data: { deletedAt },
                    });
                    await tx.productFitment.updateMany({ where: { id: { in: removedIds } }, data: { deletedAt, isPrimary: false } });
                }
                // Clear primary flags before changing the primary fitment (partial unique index).
                await tx.productFitment.updateMany({ where: { productId, deletedAt: null }, data: { isPrimary: false } });
                // Temporarily retire retained rows to allow exchanging vehicle assignments without collisions.
                await tx.productFitment.updateMany({ where: { productId, deletedAt: null }, data: { deletedAt: new Date() } });
                for (const { id, ...fitment } of fitments) {
                    if (id) await tx.productFitment.update({ where: { id }, data: { ...fitment, deletedAt: null } });
                    else addedFitments.push(await tx.productFitment.create({ data: { ...fitment, productId }, select: { id: true } }));
                }
            }
            const product = await tx.product.update({
                where: { id: productId, deletedAt: null },
                data: {
                    ...data, contentVersion: { increment: 1 },
                    ...(bolmaListings.length > 0 && { bolmaSyncStatus: 'SYNCED' }),
                    ...(bolmaUpdate && { bolmaSyncStatus: 'PENDING', bolmaPendingUpdate: bolmaUpdate, bolmaLastError: null }),
                },
                select: productSelect,
            });
            const updates = prepareUpdates(product);
            for (const { listingId, input, verifyDraft, attemptId } of updates) {
                const pendingUpdate = JSON.stringify({ attemptId, input, contentVersion: product.contentVersion, verifyDraft });
                const count = await tx.$executeRaw`
                    UPDATE "ProductExternalListing" SET "syncStatus" = 'PENDING', "lastError" = NULL, "updatedAt" = CURRENT_TIMESTAMP,
                        "marketplaceSnapshot" = COALESCE("marketplaceSnapshot", '{}'::jsonb) || jsonb_build_object('pendingUpdate', ${pendingUpdate}::jsonb)
                    WHERE id = ${listingId} AND "productId" = ${productId} AND "externalId" IS NOT NULL AND "deletedAt" IS NULL
                        AND "syncStatus" <> 'PENDING'`;
                if (!count) throw new AppError(ErrorNames.CONFLICT, 409, 'Oferta jest niedostępna lub trwa jej synchronizacja.');
            }
            const retriedDrafts = [];
            for (const draft of draftRetries) retriedDrafts.push(await this.reserveFailedDraft(tx, productId, draft));
            if ((updates.length || draftRetries.length) && !integrations.length && !bolmaListings.length) {
                return { product: await tx.product.findUniqueOrThrow({ where: { id: productId }, select: productSelect }), drafts: [], updates, retriedDrafts };
            }
            return { ...await this.reserveListings(tx, product, addedFitments, integrations, bolmaListings), updates, retriedDrafts };
        });
    }

    static reserveDeletion(productId: string, updatedAt: Date, startedAt: Date) {
        return prisma.$transaction(async (tx) => {
            await this.lockProductForDeletion(tx, productId);
            const busy = await tx.productExternalListing.findFirst({
                where: { productId, deletedAt: null, OR: [
                    { syncStatus: 'PENDING' },
                    { mutationStartedAt: { gt: new Date(startedAt.getTime() - PRODUCT_OPERATION_TIMEOUT_MS) } },
                ] },
                select: { id: true },
            });
            if (busy) throw new AppError(ErrorNames.CONFLICT, 409, 'Poczekaj na zakończenie synchronizacji, edycji lub publikacji ofert.');
            const reserved = await tx.product.updateMany({
                where: {
                    id: productId, deletedAt: null, updatedAt,
                    OR: [
                        { deletionStartedAt: null }, { deletionError: { not: null } },
                        { updatedAt: { lte: new Date(startedAt.getTime() - PRODUCT_OPERATION_TIMEOUT_MS) } },
                    ],
                },
                data: { deletionStartedAt: startedAt, deletionError: null },
            });
            if (!reserved.count) throw new AppError(ErrorNames.CONFLICT, 409, 'Produkt zmienił się. Odśwież dane przed usunięciem.');
        });
    }

    static async renewDeletion(id: string, deletionStartedAt: Date) {
        const renewed = await prisma.product.updateMany({
            where: { id, deletionStartedAt, deletionError: null, deletedAt: null },
            data: { updatedAt: new Date() },
        });
        if (!renewed.count) throw new AppError(ErrorNames.CONFLICT, 409, 'Usuwanie przejęło inne zlecenie.');
    }

    static interruptDeletion(id: string, deletionStartedAt: Date, deletionError: string | null) {
        return prisma.product.updateMany({
            where: { id, deletionStartedAt, deletedAt: null },
            data: { deletionError, ...(!deletionError && { deletionStartedAt: null }) },
        });
    }

    static saveListingDeletionResult(
        startedAt: Date,
        productId: string,
        listing: { id: string; externalId: string | null },
        result: MarketplaceListingDeletionResult,
    ) {
        return prisma.$transaction(async (tx) => {
            await this.lockProductForDeletion(tx, productId, startedAt);
            const deletedAt = new Date();
            const updated = await tx.productExternalListing.updateMany({
                where: { ...listing, productId, deletedAt: null, syncStatus: { not: 'PENDING' } },
                data: result.kind === 'deleted' ? { deletedAt } : { publicationStatus: result.publicationStatus },
            });
            if (!updated.count) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Powiązanie oferty zmieniło się podczas usuwania. Ponów operację.');
            }
            if (result.kind === 'deleted') {
                await tx.productExternalListingFitment.updateMany({
                    where: { externalListingId: listing.id, deletedAt: null },
                    data: { deletedAt },
                });
            }
        });
    }

    static reserveBolmaRetry(id: string, updatedAt: Date) {
        return prisma.product.updateManyAndReturn({
            where: {
                id, updatedAt, deletedAt: null, deletionStartedAt: null, isManagedByBehemot: true, isLegacy: false, bolmaListings: { some: { deletedAt: null } },
                bolmaSyncStatus: { in: ['FAILED', 'PENDING'] },
            },
            data: { bolmaSyncStatus: 'PENDING', bolmaLastError: null },
            select: { bolmaPendingUpdate: true, updatedAt: true },
        });
    }

    static finishBolmaUpdate(id: string, updatedAt: Date, error: string | null) {
        return prisma.product.updateMany({
            where: { id, updatedAt, deletedAt: null, bolmaSyncStatus: 'PENDING' },
            data: error ? { bolmaSyncStatus: 'FAILED', bolmaLastError: error }
                : { bolmaSyncStatus: 'SYNCED', bolmaLastError: null, bolmaPendingUpdate: Prisma.DbNull },
        });
    }

    static findBolmaProductLink(externalIds: string[]) {
        return prisma.productBolmaListing.findFirst({ where: { externalId: { in: externalIds } }, select: { id: true } });
    }

    static softDeleteWithRelations(
        startedAt: Date,
        productId: string,
        deletedAt: Date,
        confirmedListings: { id: string; externalId: string | null; publicationStatus: ListingPublicationStatus }[] | null,
    ) {
        return prisma.$transaction(async (tx) => {
            await this.lockProductForDeletion(tx, productId, startedAt);

            const listings = await tx.productExternalListing.findMany({
                where: { productId, deletedAt: null },
                select: { id: true, externalId: true, syncStatus: true, publicationStatus: true },
            });
            const expected = confirmedListings && new Map(confirmedListings.map((listing) => [listing.id, listing]));
            if (listings.some(({ id, externalId, syncStatus, publicationStatus }) => {
                if (syncStatus === 'PENDING') return true;
                if (!expected) return false;
                const confirmed = expected.get(id);
                return confirmed?.externalId !== externalId || confirmed.publicationStatus !== publicationStatus;
            })) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Powiązane oferty zmieniły się podczas usuwania. Ponów operację.');
            }
            const listingIds = listings.map(({ id }) => id);
            if (listingIds.length) {
                await tx.productExternalListingFitment.updateMany({
                    where: { externalListingId: { in: listingIds }, deletedAt: null }, data: { deletedAt },
                });
                await tx.productExternalListing.updateMany({
                    where: { id: { in: listingIds }, deletedAt: null }, data: { deletedAt },
                });
            }
            await tx.productBolmaListingFitment.updateMany({
                where: { bolmaListing: { productId }, deletedAt: null }, data: { deletedAt },
            });
            await tx.productBolmaListing.updateMany({ where: { productId, deletedAt: null }, data: { deletedAt } });
            const fitments = await tx.productFitment.findMany({ where: { productId, deletedAt: null } });
            const crossReferences = await tx.productCrossReference.findMany({ where: { productId, deletedAt: null } });
            await tx.productFitment.updateMany({
                where: {
                    id: { in: fitments.map((fitment) => fitment.id) },
                    deletedAt: null,
                },
                data: {
                    deletedAt,
                },
            });
            await tx.productCrossReference.updateMany({
                where: {
                    id: { in: crossReferences.map((reference) => reference.id) },
                    deletedAt: null,
                },
                data: {
                    deletedAt,
                },
            });
            await tx.product.update({
                where: {
                    id: productId,
                    deletedAt: null,
                },
                data: {
                    deletedAt,
                },
            });
            return { fitments, crossReferences };
        });
    }

    private static async lockProductForDeletion(tx: Prisma.TransactionClient, productId: string, startedAt?: Date) {
        const products = await tx.$queryRaw<{ bolmaSyncStatus: string | null; deletionStartedAt: Date | null }[]>`
            SELECT "bolmaSyncStatus", "deletionStartedAt" FROM "Product" WHERE id = ${productId} AND "deletedAt" IS NULL FOR UPDATE`;
        if (!products.length) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono produktu.');
        if (startedAt && products[0].deletionStartedAt?.getTime() !== startedAt.getTime()) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Usuwanie przejęło inne zlecenie.');
        }
        if (products[0].bolmaSyncStatus === 'PENDING') throw new AppError(ErrorNames.CONFLICT, 409, 'Trwa aktualizacja wpisów Bolmy.');
    }

    static findActiveWarehouse(warehouseId: string) {
        return prisma.warehouse.findFirst({
            where: {
                id: warehouseId,
                deletedAt: null,
            },
            select: {
                id: true,
            },
        });
    }

    static findActiveListingTemplate(listingTemplateId: string, departmentId: string | null) {
        return prisma.productListingTemplate.findFirst({
            where: {
                id: listingTemplateId,
                deletedAt: null,
                OR: [
                    { departmentId: null },
                    { departmentId, department: { deletedAt: null } },
                ],
            },
            select: {
                id: true,
                titleTemplate: true,
                summaryTemplate: true,
                descriptionTemplate: true,
            },
        });
    }

    static findActiveDepartment(departmentId: string) {
        return prisma.department.findFirst({
            where: {
                id: departmentId,
                deletedAt: null,
            },
            select: {
                id: true,
                name: true,
                shortcut: true,
            },
        });
    }

    static findActiveProducer(producerId: string) {
        return prisma.producer.findFirst({
            where: {
                id: producerId,
                deletedAt: null,
            },
            select: {
                id: true,
                name: true,
            },
        });
    }

    static findConflictingProduct(
        productData: CreateProductDTO | UpdateProductDTO,
        excludedProductId?: string,
    ) {
        return prisma.product.findFirst({
            where: {
                id: excludedProductId
                    ? {
                        not: excludedProductId,
                    }
                    : undefined,
                deletedAt: null,
                sku: productData.sku,
            },
            select: {
                id: true,
            },
        });
    }

    static findReferencingImages(urls: string[]) {
        return prisma.product.findMany({
            where: { OR: [
                { imagesUrls: { hasSome: urls } },
                { descriptionImagesUrls: { hasSome: urls } },
            ] },
            select: { imagesUrls: true, descriptionImagesUrls: true },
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

    static async lockEditableProduct(tx: Prisma.TransactionClient, productId: string) {
        const [product] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Product" WHERE id = ${productId}
            AND "deletedAt" IS NULL AND "deletionStartedAt" IS NULL FOR UPDATE`;
        if (!product) throw new AppError(ErrorNames.CONFLICT, 409, 'Produkt jest usuwany lub już nie istnieje.');
    }

    static reserveListingUpdateRetry(
        productId: string, listingId: string, listing: { updatedAt: Date; marketplaceSnapshot: Prisma.JsonValue }, update: PendingListingUpdate,
    ) {
        return prisma.$transaction(async (tx) => {
            await this.lockEditableProduct(tx, productId);
            const snapshot = listing.marketplaceSnapshot;
            if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return { count: 0 };
            return tx.productExternalListing.updateMany({
                where: { id: listingId, productId, updatedAt: listing.updatedAt, deletedAt: null, syncStatus: 'FAILED',
                    product: { contentVersion: update.contentVersion }, integration: { isEnabled: true, deletedAt: null } },
                data: { syncStatus: 'PENDING', lastError: null, marketplaceSnapshot: { ...snapshot, pendingUpdate: update } },
            });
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
