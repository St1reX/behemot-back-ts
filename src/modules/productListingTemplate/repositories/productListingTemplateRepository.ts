import type { Prisma } from '@prisma/client';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { prisma } from '../../../config/database';
import {
    CreateProductListingTemplateDTO,
    UpdateProductListingTemplateDTO,
} from '../schemas/productListingTemplate.schema';

const productListingTemplateSelect = {
    id: true,
    products: { where: { deletedAt: null }, select: { id: true }, take: 1 },
    name: true,
    titleTemplate: true,
    summaryTemplate: true,
    descriptionTemplate: true,
    department: {
        select: {
            id: true,
            name: true,
            shortcut: true,
        },
    },
    createdAt: true,
    updatedAt: true,
};

export class ProductListingTemplateRepository {
    static findAll() {
        return prisma.productListingTemplate.findMany({
            where: {
                deletedAt: null,
                OR: [{ departmentId: null }, { department: { deletedAt: null } }],
            },
            select: productListingTemplateSelect,
            orderBy: [
                {
                    department: {
                        name: 'asc',
                    },
                },
                {
                    name: 'asc',
                },
            ],
        });
    }

    static findById(productListingTemplateId: string) {
        return prisma.productListingTemplate.findFirst({
            where: {
                id: productListingTemplateId,
                deletedAt: null,
                OR: [{ departmentId: null }, { department: { deletedAt: null } }],
            },
            select: productListingTemplateSelect,
        });
    }

    static create(productListingTemplateData: CreateProductListingTemplateDTO) {
        return prisma.productListingTemplate.create({
            data: productListingTemplateData,
            select: productListingTemplateSelect,
        });
    }

    static async lockForAssignment(tx: Prisma.TransactionClient, id: string, departmentId: string) {
        const [template] = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM "ProductListingTemplate"
            WHERE id = ${id} AND "deletedAt" IS NULL AND ("departmentId" IS NULL OR "departmentId" = ${departmentId})
            FOR SHARE`;
        if (!template) throw new AppError(ErrorNames.CONFLICT, 409, 'Szablon nie jest już dostępny dla tego działu. Odśwież dane.');
    }

    static updateUnused(id: string, data: UpdateProductListingTemplateDTO | { deletedAt: Date }) {
        return prisma.$transaction(async (tx) => {
            const [template] = await tx.$queryRaw<{ id: string }[]>`
                SELECT id FROM "ProductListingTemplate" WHERE id = ${id} AND "deletedAt" IS NULL FOR UPDATE`;
            if (!template) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono szablonu oferty.');
            const assigned = await tx.product.findFirst({
                where: { listingTemplateId: id, deletedAt: null }, select: { id: true },
            });
            if (assigned) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Nie można edytować ani usunąć szablonu przypisanego do produktu.');
            }
            return tx.productListingTemplate.update({
                where: { id, deletedAt: null }, data, select: productListingTemplateSelect,
            });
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
            },
        });
    }

    static findByName(productListingTemplateName: string, excludedProductListingTemplateId?: string) {
        return prisma.productListingTemplate.findFirst({
            where: {
                id: excludedProductListingTemplateId
                    ? {
                        not: excludedProductListingTemplateId,
                    }
                    : undefined,
                deletedAt: null,
                name: productListingTemplateName,
            },
            select: {
                id: true,
            },
        });
    }
}
