import { randomUUID } from 'node:crypto';
import type { ListingPublicationStatus, MarketplaceIntegrationChannel, Prisma } from '@prisma/client';
import type { MarketplaceListingDeletionResult, MarketplaceListingDraftResult } from '../../marketplaceIntegrations/offers/types/offers.types';
import { PRODUCT_CONTENT_VERSIONS } from '../constants/productVersions';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { validateProductFitments } from '../../productFitment/validateProductFitments';
import { prisma } from '../../../config/database';
import { CreateProductDTO, UpdateProductDetailsDTO, UpdateProductDTO } from '../schemas/product.schema';

const productSelect = {
    id: true,
    isLegacy: true,
    isManagedByBehemot: true,
    contentVersion: true,
    imagesUrls: true,
    descriptionImagesUrls: true,
    includePhotosInDescription: true,
    bolmaProductId: true,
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
                deletedAt: null, id: afterId ? { gt: afterId } : undefined,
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
            select: productSelect,
        });
    }

    static create(
        productData: CreateProductDTO & { bolmaProductId?: string },
        integrations: { id: string; channel: MarketplaceIntegrationChannel }[] = [],
    ) {
        return prisma.$transaction(async (tx) => {
            const { productFitments, ...data } = productData;
            const fitments = await validateProductFitments(tx, productFitments ?? []);
            const product = await tx.product.create({
                data: { ...data, isLegacy: false, isManagedByBehemot: data.isManagedByBehemot ?? true, contentVersion: PRODUCT_CONTENT_VERSIONS.INITIAL, productFitments: { create: fitments.map(({ id: _id, ...fitment }) => fitment) } },
                select: productSelect,
            });
            const drafts = product.productFitments.flatMap((fitment) => integrations.map(({ id, channel }) => ({
                id: randomUUID(), productId: product.id, integrationId: id, channel, productFitmentId: fitment.id,
            })));
            if (!drafts.length) return { product, drafts };
            await tx.productExternalListing.createMany({
                data: drafts.map(({ productFitmentId: _fitmentId, ...draft }) => ({ ...draft, syncStatus: 'PENDING' })),
            });
            await tx.productExternalListingFitment.createMany({
                data: drafts.map(({ id, productFitmentId }) => ({ externalListingId: id, productFitmentId })),
            });
            return { product: await tx.product.findUniqueOrThrow({ where: { id: product.id }, select: productSelect }), drafts };
        });
    }

    static findDraftIntegrations(ids: string[]) {
        return prisma.marketplaceIntegration.findMany({
            where: { id: { in: ids }, deletedAt: null, isEnabled: true, channel: { in: ['ALLEGRO', 'ERLI', 'EMAG'] } },
            select: { id: true, channel: true, name: true, publicationDefaults: true },
        });
    }

    static saveListingDraft(id: string, version: number, draft: MarketplaceListingDraftResult, marketplaceSnapshot: Prisma.InputJsonObject) {
        const { error, ...data } = draft;
        return prisma.productExternalListing.updateMany({
            where: { id, syncStatus: 'PENDING', deletedAt: null, product: { deletedAt: null } },
            data: {
                ...data, syncStatus: error ? 'FAILED' : 'SYNCED', lastError: error ?? null,
                ...(!error ? { lastSyncedAt: new Date(), lastSyncedContentVersion: version, marketplaceSnapshot } : {}),
            },
        });
    }

    static isListingDraftActive(id: string) {
        return prisma.productExternalListing.findFirst({
            where: {
                id, syncStatus: 'PENDING', deletedAt: null, product: { deletedAt: null },
                integration: { deletedAt: null, isEnabled: true },
            },
            select: { id: true },
        });
    }

    static failListingDrafts(ids: string[], lastError: string) {
        return prisma.productExternalListing.updateMany({
            where: { id: { in: ids }, syncStatus: 'PENDING', deletedAt: null },
            data: { syncStatus: 'FAILED', lastError },
        });
    }

    static update(
        productId: string,
        data: Omit<UpdateProductDTO, 'productFitments'> | UpdateProductDetailsDTO,
        productFitments?: UpdateProductDTO['productFitments'],
    ) {
        return prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${productId} FOR UPDATE`;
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
                await tx.productFitment.updateMany({ where: { id: { in: removedIds } }, data: { deletedAt: new Date(), isPrimary: false } });
                // Clear primary flags before changing the primary fitment (partial unique index).
                await tx.productFitment.updateMany({ where: { productId, deletedAt: null }, data: { isPrimary: false } });
                // Temporarily retire retained rows to allow exchanging vehicle assignments without collisions.
                await tx.productFitment.updateMany({ where: { productId, deletedAt: null }, data: { deletedAt: new Date() } });
                for (const { id, ...fitment } of fitments) {
                    if (id) await tx.productFitment.update({ where: { id }, data: { ...fitment, deletedAt: null } });
                    else await tx.productFitment.create({ data: { ...fitment, productId } });
                }
            }
            return tx.product.update({ where: { id: productId, deletedAt: null }, data: { ...data, contentVersion: { increment: 1 } }, select: productSelect });
        });
    }

    static saveListingDeletionResult(
        productId: string,
        listing: { id: string; externalId: string | null },
        result: MarketplaceListingDeletionResult,
    ) {
        return prisma.$transaction(async (tx) => {
            await this.lockProductForDeletion(tx, productId);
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

    static clearBolmaProductId(productId: string, bolmaProductId: string) {
        return prisma.product.updateMany({
            where: { id: productId, bolmaProductId, deletedAt: null },
            data: { bolmaProductId: null },
        });
    }

    static findBolmaProductLink(bolmaProductId: string) {
        return prisma.product.findUnique({ where: { bolmaProductId }, select: { id: true } });
    }

    static softDeleteWithRelations(
        productId: string,
        deletedAt: Date,
        confirmedListings: { id: string; externalId: string | null; publicationStatus: ListingPublicationStatus }[],
    ) {
        return prisma.$transaction(async (tx) => {
            await this.lockProductForDeletion(tx, productId);

            const listings = await tx.productExternalListing.findMany({
                where: { productId, deletedAt: null },
                select: { id: true, externalId: true, syncStatus: true, publicationStatus: true },
            });
            const expected = new Map(confirmedListings.map((listing) => [listing.id, listing]));
            if (listings.some(({ id, externalId, syncStatus, publicationStatus }) => {
                const confirmed = expected.get(id);
                return confirmed?.externalId !== externalId || confirmed.publicationStatus !== publicationStatus || syncStatus === 'PENDING';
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

    private static async lockProductForDeletion(tx: Prisma.TransactionClient, productId: string) {
        const products = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM "Product" WHERE id = ${productId} AND "deletedAt" IS NULL FOR UPDATE`;
        if (!products.length) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono produktu.');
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

    static findForListingSync(productId: string) {
        return prisma.product.findFirst({
            where: {
                id: productId,
                deletedAt: null,
            },
            select: {
                id: true,
                externalListings: {
                    where: {
                        deletedAt: null,
                    },
                    select: {
                        id: true,
                        channel: true,
                        externalId: true,
                    },
                },
            },
        });
    }
}
