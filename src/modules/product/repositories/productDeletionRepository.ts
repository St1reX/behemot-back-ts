import type { Prisma } from '@prisma/client';
import { prisma } from '../../../config/database';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import type { MarketplaceListingDeletionResult } from '../../marketplaceIntegrations/offers/types/offers.types';
import { PRODUCT_OPERATION_TIMEOUT_MS } from '../constants/productOperations';
import type { ConfirmedListing } from '../types/product.types';

export class ProductDeletionRepository {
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

    static softDeleteWithRelations(
        startedAt: Date,
        productId: string,
        deletedAt: Date,
        confirmedListings: ConfirmedListing[] | null,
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
}
