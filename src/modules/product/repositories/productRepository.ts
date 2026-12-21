import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { BolmaProductListing } from '../../bolma/types/bolma.product.types';
import type { BolmaProductUpdate } from '../../bolma/schemas/bolma.schema';
import type { PendingListingUpdate, ProductDraftIntegration, ProductListingUpdate, ProductUpdateOptions } from '../types/product.types';
import { PRODUCT_CONTENT_VERSIONS } from '../constants/productVersions';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { ProductListingTemplateRepository } from '../../productListingTemplate/repositories/productListingTemplateRepository';
import { validateProductFitments } from '../../productFitment/validateProductFitments';
import { prisma } from '../../../config/database';
import type { CreateProductDTO, UpdateProductDetailsDTO, UpdateProductDTO } from '../types/product.request.types';
import { ProductListingRepository } from './productListingRepository';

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
        const drafts = await ProductListingRepository.reserveDrafts(tx, product.id, draftFitments, integrations);
        if (!drafts.length && !bolmaListings.length) return { product, drafts };
        return { product: await tx.product.findUniqueOrThrow({ where: { id: product.id }, select: productSelect }), drafts };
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
            await ProductListingRepository.reserveListingUpdates(tx, productId, product.contentVersion, updates);
            const retriedDrafts = [];
            for (const draft of draftRetries) retriedDrafts.push(await ProductListingRepository.reserveFailedDraft(tx, productId, draft));
            if ((updates.length || draftRetries.length) && !integrations.length && !bolmaListings.length) {
                return { product: await tx.product.findUniqueOrThrow({ where: { id: productId }, select: productSelect }), drafts: [], updates, retriedDrafts };
            }
            return { ...await this.reserveListings(tx, product, addedFitments, integrations, bolmaListings), updates, retriedDrafts };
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
            return ProductListingRepository.savePendingListingUpdate(tx, productId, listingId, listing, update);
        });
    }
}
