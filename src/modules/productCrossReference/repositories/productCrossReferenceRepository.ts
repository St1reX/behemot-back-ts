import { ProductRepository } from '../../product/repositories/productRepository';
import { prisma } from '../../../config/database';
import {
    CreateProductCrossReferenceDTO,
    UpdateProductCrossReferenceDTO,
} from '../schemas/productCrossReference.schema';

const productCrossReferenceSelect = {
    id: true,
    product: {
        select: {
            id: true,
            sku: true,
        },
    },
    contractor: {
        select: {
            id: true,
            name: true,
        },
    },
    contractorSku: true,
    contractorEan: true,
    createdAt: true,
    updatedAt: true,
};

const activeProductCrossReferenceRelationsWhere = {
    product: {
        deletedAt: null,
    },
    contractor: {
        deletedAt: null,
    },
};

export class ProductCrossReferenceRepository {
    static findAll() {
        return prisma.productCrossReference.findMany({
            where: {
                deletedAt: null,
                ...activeProductCrossReferenceRelationsWhere,
            },
            select: productCrossReferenceSelect,
            orderBy: [
                {
                    product: {
                        sku: 'asc',
                    },
                },
                {
                    contractor: {
                        name: 'asc',
                    },
                },
            ],
        });
    }

    static findById(productCrossReferenceId: string) {
        return prisma.productCrossReference.findFirst({
            where: {
                id: productCrossReferenceId,
                deletedAt: null,
                ...activeProductCrossReferenceRelationsWhere,
            },
            select: productCrossReferenceSelect,
        });
    }

    static create(productCrossReferenceData: CreateProductCrossReferenceDTO) {
        return prisma.$transaction(async (tx) => {
            await ProductRepository.lockEditableProduct(tx, productCrossReferenceData.productId);
            return tx.productCrossReference.create({
                data: productCrossReferenceData,
                select: productCrossReferenceSelect,
            });
        });
    }

    static update(
        productCrossReferenceId: string,
        productCrossReferenceData: UpdateProductCrossReferenceDTO,
    ) {
        return prisma.$transaction(async (tx) => {
            const existing = await tx.productCrossReference.findUniqueOrThrow({
                where: { id: productCrossReferenceId, deletedAt: null }, select: { productId: true },
            });
            const ids = new Set([existing.productId, productCrossReferenceData.productId]);
            for (const id of [...ids].sort()) await ProductRepository.lockEditableProduct(tx, id);
            return tx.productCrossReference.update({
                where: {
                    id: productCrossReferenceId, productId: existing.productId,
                    deletedAt: null,
                },
                data: productCrossReferenceData,
                select: productCrossReferenceSelect,
            });
        });
    }

    static softDelete(productCrossReferenceId: string) {
        return prisma.$transaction(async (tx) => {
            const existing = await tx.productCrossReference.findUniqueOrThrow({
                where: { id: productCrossReferenceId, deletedAt: null }, select: { productId: true },
            });
            await ProductRepository.lockEditableProduct(tx, existing.productId);
            return tx.productCrossReference.update({
                where: {
                    id: productCrossReferenceId, productId: existing.productId,
                    deletedAt: null,
                },
                data: {
                    deletedAt: new Date(),
                },
            });
        });
    }

    static findActiveProduct(
        productCrossReferenceData: CreateProductCrossReferenceDTO | UpdateProductCrossReferenceDTO,
    ) {
        return prisma.product.findFirst({
            where: {
                id: productCrossReferenceData.productId,
                deletedAt: null,
            },
            select: {
                id: true,
            },
        });
    }

    static findActiveContractor(
        productCrossReferenceData: CreateProductCrossReferenceDTO | UpdateProductCrossReferenceDTO,
    ) {
        return prisma.contractor.findFirst({
            where: {
                id: productCrossReferenceData.contractorId,
                deletedAt: null,
            },
            select: {
                id: true,
            },
        });
    }

    static findConflictingCrossReference(
        productCrossReferenceData: CreateProductCrossReferenceDTO | UpdateProductCrossReferenceDTO,
        excludedProductCrossReferenceId?: string,
    ) {
        return prisma.productCrossReference.findFirst({
            where: {
                id: excludedProductCrossReferenceId
                    ? {
                        not: excludedProductCrossReferenceId,
                    }
                    : undefined,
                deletedAt: null,
                OR: [
                    {
                        productId: productCrossReferenceData.productId,
                        contractorId: productCrossReferenceData.contractorId,
                        contractorSku: productCrossReferenceData.contractorSku,
                    },
                    ...(productCrossReferenceData.contractorEan
                        ? [
                            {
                                contractorEan: productCrossReferenceData.contractorEan,
                            },
                        ]
                        : []),
                ],
            },
            select: {
                id: true,
            },
        });
    }
}
