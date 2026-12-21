import { randomUUID } from 'node:crypto';
import { Prisma, OperationStatus } from '@prisma/client';
import { prisma } from '../../../config/database';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { PRODUCT_CONTENT_VERSIONS } from '../../product/constants/productVersions';
import { ImportProductSchema } from '../../product/schemas/product.schema';
import { validateProductFitments } from '../../product/repositories/validateProductFitments';
import { BolmaProductRow, BolmaImportDictionaries, mapBolmaProduct, mapBolmaMeasurements } from '../mapper/bolmaProduct.mapper';
import type { ProductImportResult } from '../types/imports.types';
import type { SeedVehicle } from '../../bolma/vehicleCatalog';

export class BolmaImportRepository {
    static async readDictionaries(vehicles: SeedVehicle[]): Promise<BolmaImportDictionaries> {
        const [brands, departments] = await Promise.all([
            prisma.carBrand.findMany({ where: { deletedAt: null }, include: {
                models: { where: { deletedAt: null }, include: { carGenerations: { where: { deletedAt: null } } } },
            } }),
            prisma.department.findMany({ where: { deletedAt: null }, select: { id: true, shortcut: true, name: true } }),
        ]);
        return { brands, departments, vehicles };
    }

    static async importRecord(rows: BolmaProductRow[], dictionaries: BolmaImportDictionaries,
        userId: string): Promise<ProductImportResult> {
        return prisma.$transaction(async (tx): Promise<ProductImportResult> => {
            const conflict = (message: string, productId?: string): ProductImportResult => ({
                status: 'conflict', message, ...(productId ? { productId } : {}),
            });
            const row = rows[rows.length - 1];
            if (!row.nr_kat) return { status: 'skipped', message: 'Brak SKU.' };
            await tx.$queryRaw`SELECT id FROM "Product" WHERE sku = ${row.nr_kat} FOR UPDATE`;

            // Include soft-deleted products: their SKU must not be silently reassigned.
            const existing = await tx.product.findMany({
                where: { sku: row.nr_kat }, select: {
                    id: true, isLegacy: true, contentVersion: true, deletedAt: true, customName: true, length: true, weight: true,
                    bolmaListings: { where: { deletedAt: null }, select: { externalId: true, categoryId: true } },
                },
            });
            if (existing.length > 1) return conflict('SKU wskazuje wiele produktów. Bez zmian.');
            if (existing.length === 1) {
                const product = existing[0];
                const categories = new Map(product.bolmaListings.map((link) => [link.externalId, link.categoryId]));
                if (categories.size !== rows.length || rows.some((entry) => categories.get(entry.id) !== entry.id_kat)) {
                    return conflict('Powiązania SKU różnią się od aktywnych wpisów Bolmy. Pozostawiono bez zmian.', product.id);
                }
                if (!product.deletedAt && !product.isLegacy) {
                    return { status: 'existing', productId: product.id, message: 'Produkt został dodany do Bolmy z Behemota.' };
                }
                if (product.deletedAt || product.contentVersion !== PRODUCT_CONTENT_VERSIONS.IMPORTED) {
                    return conflict('SKU zajęte przez produkt zarządzany przez Behemotha lub usunięty. Bez zmian.', product.id);
                }
                const measurements = mapBolmaMeasurements(row.params);
                const data: { customName?: string; length?: number; weight?: number } = {};
                const dataBefore: { customName?: string | null; length?: number | null; weight?: number | null } = {};
                if (!product.customName?.trim() && row.tytul) {
                    const customName = ImportProductSchema.shape.customName.parse(row.tytul);
                    if (!customName) throw new Error('Niepoprawna nazwa produktu Bolmy.');
                    data.customName = customName;
                    dataBefore.customName = product.customName;
                }
                for (const field of ['length', 'weight'] as const) {
                    const value = measurements.data[field];
                    if ((product[field] === null || product[field].lte(0)) && value !== null) {
                        data[field] = value;
                        dataBefore[field] = product[field]?.toNumber() ?? null;
                    }
                }
                if (Object.keys(data).length) {
                    const productSnapshot = {
                        customName: data.customName ?? product.customName,
                        length: data.length ?? product.length?.toNumber() ?? null,
                        weight: data.weight ?? product.weight?.toNumber() ?? null,
                    };
                    const details = { dataBefore, dataAfter: data, warnings: measurements.warnings, productSnapshot };
                    await tx.product.update({ where: { id: product.id, isLegacy: true, deletedAt: null,
                        contentVersion: PRODUCT_CONTENT_VERSIONS.IMPORTED }, data });
                    await tx.log.create({ data: {
                        userId, entityName: ENTITIES.PRODUCT, entityId: product.id,
                        action: ACTIONS.UPDATE, operationStatus: OperationStatus.SUCCESS,
                        comment: `Uzupełnienie danych z Bolmy: products / ${row.id}.`,
                        dataBefore, dataAfter: data,
                    } });
                    return { status: 'updated', productId: product.id,
                        message: 'Uzupełniono puste dane produktu legacy z Bolmy.', ...details };
                }
                return { status: 'existing', productId: product.id,
                    message: 'Istnieje produkt legacy z tym SKU. Pozostawiono bez zmian.', warnings: measurements.warnings,
                    productSnapshot: { customName: product.customName, length: product.length?.toNumber() ?? null,
                        weight: product.weight?.toNumber() ?? null } };
            }

            const mapped = mapBolmaProduct(rows, dictionaries);
            const { productFitments, ...data } = mapped.data;
            const fitments = (await validateProductFitments(tx, productFitments ?? [])).map((fitment) => ({ ...fitment, id: randomUUID() }));
            // Protect against deleted/changed departments between dictionary read and save.
            if (data.departmentId) {
                const department = await tx.department.findFirst({
                    where: { id: data.departmentId, deletedAt: null }, select: { shortcut: true },
                });
                if (department?.shortcut.trim().toUpperCase() !== row.department_sign) {
                    throw new Error('Dział zmienił się podczas importu; ponów rekord.');
                }
            }
            const product = await tx.product.create({ data: {
                ...data,
                isLegacy: true,
                contentVersion: PRODUCT_CONTENT_VERSIONS.IMPORTED,
                productFitments: { create: fitments },
            } });
            const listings = mapped.listings.map(({ externalId, categoryId, fitmentIndexes }) => ({
                id: randomUUID(), productId: product.id, externalId, categoryId,
                fitmentIds: fitmentIndexes.map((index) => fitments[index].id),
            }));
            await tx.productBolmaListing.createMany({ data: listings.map(({ fitmentIds: _, ...listing }) => listing) });
            const links = listings.flatMap(({ id, fitmentIds }) =>
                fitmentIds.map((productFitmentId) => ({ bolmaListingId: id, productFitmentId })));
            if (links.length) await tx.productBolmaListingFitment.createMany({ data: links });
            await tx.log.create({ data: {
                userId,
                entityName: ENTITIES.PRODUCT,
                entityId: product.id,
                action: ACTIONS.CREATE,
                operationStatus: OperationStatus.SUCCESS,
                comment: `Import Bolma: products / ${rows.map(({ id }) => id).join(', ')}`,
                dataBefore: Prisma.DbNull,
                dataAfter: { ...mapped.data, productFitments: fitments, bolmaListings: listings, isLegacy: true, contentVersion: PRODUCT_CONTENT_VERSIONS.IMPORTED },
            } });
            return { status: 'created', productId: product.id, message: `Utworzono produkt legacy. Wpisy Bolmy: ${rows.length}. Dane wspólne z ID ${row.id}.`,
                warnings: mapped.warnings, mappedProduct: mapped.data,
                departmentLabel: mapped.departmentLabel, fitmentLabels: mapped.fitmentLabels };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    }
}
