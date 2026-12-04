import { Prisma, OperationStatus } from '@prisma/client';
import { Int, NVarChar } from 'mssql';
import { prisma } from '../../../config/database';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { PRODUCT_CONTENT_VERSIONS } from '../../product/constants/productVersions';
import { bolmaDatabasePool } from '../config/database';
import { getOptimaDatabasePool } from '../config/optima.database';
import { OPTIMA_PRICE } from '../config/imports.config';
import { mapOptimaProduct, OptimaProductRowSchema } from '../mapper/optimaProduct.mapper';
import type { OptimaProductRow } from '../mapper/optimaProduct.mapper';
import type { ProductImportResult, ProductImportValues } from '../types/imports.types';
import type { RowDataPacket } from 'mysql2/promise';
import { env } from '../../../config/env';

export class OptimaImportRepository {
    static async checkConnection(): Promise<void> {
        const pool = await getOptimaDatabasePool();
        await pool.request().query('SELECT 1');
    }

    static async readTargetSkus(): Promise<string[]> {
        const [rows] = await bolmaDatabasePool.query<(RowDataPacket & { sku: string | null })[]>({
            sql: 'SELECT DISTINCT nr_kat AS sku FROM products WHERE status = ?',
            values: [1], timeout: env.BOLMA_PRODUCTS_CATALOG_MYSQL_CONNECT_TIMEOUT_MS,
        });
        const bolmaSkus = [...new Set(rows.map((row) => row.sku?.trim()).filter((sku): sku is string => Boolean(sku)))];
        const skus = new Set<string>();
        for (let offset = 0; offset < bolmaSkus.length; offset += 1000) {
            const products = await prisma.product.findMany({
                where: { sku: { in: bolmaSkus.slice(offset, offset + 1000) }, deletedAt: null,
                    isLegacy: true, contentVersion: PRODUCT_CONTENT_VERSIONS.IMPORTED },
                select: { sku: true }, orderBy: { sku: 'asc' },
            });
            for (const product of products) skus.add(product.sku);
        }
        return [...skus].sort();
    }

    static async readSourceRows(skus: string[]): Promise<Map<string, OptimaProductRow[]>> {
        const pool = await getOptimaDatabasePool();
        const request = pool.request();
        request.input('priceList', Int, OPTIMA_PRICE.number);
        const parameters = skus.map((sku, index) => {
            request.input(`sku${index}`, NVarChar, sku);
            return `@sku${index}`;
        });
        if (!parameters.length) return new Map();
        const { recordset } = await request.query<OptimaProductRow>(`
            SELECT CAST(t.Twr_TwrId AS varchar(20)) AS sourceId, LTRIM(RTRIM(t.Twr_Kod)) AS sku,
                t.Twr_Nazwa AS customName,
                CONVERT(varchar(50), c.TwC_Wartosc) AS price, c.TwC_Typ AS priceType, c.TwC_Waluta AS currency,
                CONVERT(varchar(50), t.Twr_WagaKG) AS weight,
                CONVERT(varchar(50), t.Twr_JMDlugCm) AS length,
                CONVERT(varchar(50), t.Twr_JMSzerCm) AS width,
                CONVERT(varchar(50), t.Twr_JMWysCm) AS height
            FROM CDN.Towary t
            LEFT JOIN CDN.TwrCeny c ON c.TwC_TwrID = t.Twr_TwrId AND c.TwC_TwCNumer = @priceList
            WHERE t.Twr_NieAktywny = 0 AND LTRIM(RTRIM(t.Twr_Kod)) IN (${parameters.join(', ')})
            ORDER BY t.Twr_TwrId, c.TwC_TwCID
        `);
        const bySku = new Map<string, OptimaProductRow[]>();
        for (const row of recordset) {
            const sku = row.sku.trim();
            const entries = bySku.get(sku) ?? [];
            entries.push(row);
            bySku.set(sku, entries);
        }
        return bySku;
    }

    static async updateRecord(sku: string, rows: OptimaProductRow[], userId: string): Promise<ProductImportResult> {
        if (!rows.length) return { status: 'skipped', message: 'Brak aktywnego towaru z tym kodem w Optimie.' };
        if (rows.length !== 1) return { status: 'conflict', message: `Wiele towarów lub cen z cennika ${OPTIMA_PRICE.number} dla jednego SKU. Bez zmian.` };
        const row = OptimaProductRowSchema.parse(rows[0]);
        const mapped = mapOptimaProduct(row);
        return prisma.$transaction(async (tx): Promise<ProductImportResult> => {
            await tx.$queryRaw`SELECT id FROM "Product" WHERE sku = ${sku} FOR UPDATE`;
            const products = await tx.product.findMany({ where: { sku }, select: {
                id: true, isLegacy: true, contentVersion: true, deletedAt: true,
                customName: true, price: true, weight: true, length: true, width: true, height: true,
            } });
            if (products.length !== 1) return { status: 'conflict', message: 'Brak jednoznacznego produktu w Behemocie. Bez zmian.' };
            const product = products[0];
            if (product.deletedAt || !product.isLegacy || product.contentVersion !== PRODUCT_CONTENT_VERSIONS.IMPORTED) {
                return { status: 'conflict', productId: product.id, message: 'Produkt został usunięty lub jest zarządzany przez Behemotha. Bez zmian.' };
            }
            const dataBefore: ProductImportValues = {};
            const dataAfter: ProductImportValues = {};
            const productSnapshot: ProductImportValues = { customName: product.customName };
            if (mapped.data.customName !== undefined && mapped.data.customName !== product.customName) {
                dataBefore.customName = product.customName;
                dataAfter.customName = mapped.data.customName;
                productSnapshot.customName = mapped.data.customName;
            }
            for (const field of ['price', 'weight', 'length', 'width', 'height'] as const) {
                const value = mapped.data[field];
                productSnapshot[field] = product[field]?.toNumber() ?? null;
                if (value !== undefined && value !== null && !product[field]?.eq(value)) {
                    dataBefore[field] = productSnapshot[field];
                    dataAfter[field] = value;
                    productSnapshot[field] = value;
                }
            }
            const details = { productId: product.id, warnings: mapped.warnings, productSnapshot };
            if (!Object.keys(dataAfter).length) return { status: 'existing', message: 'Brak zmian.', ...details };
            await tx.product.update({ where: { id: product.id, deletedAt: null,
                isLegacy: true, contentVersion: PRODUCT_CONTENT_VERSIONS.IMPORTED }, data: dataAfter });
            await tx.log.create({ data: {
                userId, entityName: ENTITIES.PRODUCT, entityId: product.id, action: ACTIONS.UPDATE,
                operationStatus: OperationStatus.SUCCESS, comment: `Import Optima: towar ${row.sourceId}, cennik ${OPTIMA_PRICE.number}, ${OPTIMA_PRICE.label} ${OPTIMA_PRICE.currency}.`,
                dataBefore, dataAfter,
            } });
            return { status: 'updated', message: 'Zaktualizowano dane produktu Bolmy z Optimy.', dataBefore, dataAfter, ...details };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    }
}
