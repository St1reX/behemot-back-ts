import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { env } from '../../../config/env';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { canonicalBrand, normalizeName } from '../vehicleCatalog';
import { bolmaDatabasePool } from '../config/database';
import type { BolmaPublicationDTO } from '../schemas/bolma.schema';

const timeout = env.BOLMA_PRODUCTS_CATALOG_MYSQL_CONNECT_TIMEOUT_MS;
const categoryPattern = '^(001001|001004)([0-9]{3}){0,2}$';

export async function checkBolmaConnection(): Promise<void> {
    const connection = await bolmaDatabasePool.getConnection();
    try {
        await connection.query({ sql: 'SELECT 1', timeout });
        connection.release();
    } catch (error) {
        connection.destroy();
        throw error;
    }
}

export async function readBolmaSourceRows(): Promise<RowDataPacket[]> {
    const [rows] = await bolmaDatabasePool.query<RowDataPacket[]>({
        sql: `SELECT CAST(p.id AS CHAR) AS id, p.nr_kat, p.tytul, p.id_kat, p.pozycja_magazynowa, p.department_sign
            FROM products p WHERE p.status = ? ORDER BY p.id ASC`,
        values: [1],
        timeout,
    });
    const [params] = await bolmaDatabasePool.query<RowDataPacket[]>({
        sql: `SELECT CAST(pp.product_id AS CHAR) AS product_id, pp.param_id, pp.value
            FROM products_2_params pp JOIN products p ON p.id = pp.product_id
            WHERE p.status = ? AND pp.param_id IN (1, 2, 4) ORDER BY pp.id ASC`,
        values: [1],
        timeout,
    });
    const paramsByProduct = new Map<string, { param_id: unknown; value: unknown }[]>();
    for (const param of params) {
        const productParams = paramsByProduct.get(param.product_id) ?? [];
        productParams.push({ param_id: param.param_id, value: param.value });
        paramsByProduct.set(param.product_id, productParams);
    }
    return rows.map((row) => Object.assign(row, { params: paramsByProduct.get(row.id) ?? [] }));
}

export async function readBolmaActiveSkus(): Promise<string[]> {
    const [rows] = await bolmaDatabasePool.query<(RowDataPacket & { sku: string | null })[]>({
        sql: 'SELECT DISTINCT nr_kat AS sku FROM products WHERE status = ?',
        values: [1], timeout,
    });
    return [...new Set(rows.map((row) => row.sku?.trim()).filter((sku): sku is string => Boolean(sku)))];
}

interface BolmaCategory {
    id: string;
    title: string;
    slug: string;
}

export async function readBolmaCategories() {
    const [rows] = await bolmaDatabasePool.execute<(RowDataPacket & BolmaCategory)[]>({
        sql: `SELECT id_kat AS id, tytul AS title, tytul_seo AS slug FROM categories
              WHERE code = 'pl_pl' AND status = 1 AND type = 2 AND id_kat REGEXP ? ORDER BY id_kat`,
        values: [categoryPattern], timeout,
    });
    return rows;
}

async function createCategory(connection: PoolConnection, parent: BolmaCategory, title: string): Promise<BolmaCategory> {
    const [siblings] = await connection.execute<(RowDataPacket & { id: string })[]>({
        sql: `SELECT id_kat AS id FROM categories WHERE id_kat LIKE ? AND CHAR_LENGTH(id_kat) = ?`,
        values: [`${parent.id}%`, parent.id.length + 3], timeout,
    });
    const assigned = new Set(siblings.map(({ id }) => id.slice(-3)));
    let suffix: string | undefined;
    for (let index = 1; index <= 999 && !suffix; index++) {
        const candidate = String(index).padStart(3, '0');
        if (!assigned.has(candidate)) suffix = candidate;
    }
    if (!suffix) throw new AppError(ErrorNames.CONFLICT, 409, 'W tej gałęzi katalogu Bolmy zabrakło wolnych identyfikatorów kategorii.');
    const id = parent.id + suffix;
    const segment = title.toLowerCase().replace(/ł/gu, 'l').normalize('NFD')
        .replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '');
    const slug = `${parent.slug}/${segment.slice(0, 254 - parent.slug.length - id.length)}-${id}`;
    await connection.execute({
        sql: `INSERT INTO categories (id_kat, tytul, tytul_seo, status, type, code, section_name, opened, id_kat_pl)
              VALUES (?, ?, ?, 1, 2, 'pl_pl', '', 0, '')`,
        values: [id, title, slug], timeout,
    });
    return { id, title, slug };
}

export async function createBolmaProduct(
    publication: BolmaPublicationDTO,
    product: {
        sku: string; title: string; vehicle: string; modelCategory: string; brand: string;
        warehouseLocation: string; department: string; quantity: number;
        modelTitles: ReadonlySet<string>; sourceIds: ReadonlySet<string>;
    },
): Promise<string> {
    const selection = publication.category;
    const branchId = selection.action === 'create' ? selection.branchId : selection.categoryId.slice(0, 6);
    const connection = await bolmaDatabasePool.getConnection();
    let committingProductId: number | undefined;
    try {
        await connection.beginTransaction();
        const [roots] = await connection.execute<(RowDataPacket & BolmaCategory)[]>({
            sql: `SELECT id_kat AS id, tytul AS title, tytul_seo AS slug FROM categories
                  WHERE id_kat = ? AND code = 'pl_pl' AND status = 1 AND type = 2 FOR UPDATE`,
            values: [branchId], timeout,
        });
        const branch = roots[0];
        if (!branch) throw new AppError(ErrorNames.CONFLICT, 409, 'Wybrana gałąź katalogu Bolmy jest niedostępna.');
        const [duplicates] = await connection.execute<RowDataPacket[]>({
            sql: 'SELECT id FROM products WHERE TRIM(nr_kat) = ? LIMIT 1', values: [product.sku], timeout,
        });
        if (duplicates.length) throw new AppError(ErrorNames.CONFLICT, 409, 'Produkt z tym SKU jest już w katalogu Bolmy.');

        const [children] = await connection.execute<(RowDataPacket & BolmaCategory)[]>({
            sql: `SELECT c.id_kat AS id, c.tytul AS title, c.tytul_seo AS slug FROM categories c
                  WHERE c.id_kat LIKE ? AND c.id_kat REGEXP ? AND c.status = 1 AND c.code = 'pl_pl' AND c.type = 2`,
            values: [`${branchId}%`, categoryPattern], timeout,
        });
        const activeBrands = children.filter(({ id }) => id.length === 9);
        let categoryId: string;
        if (selection.action === 'select') {
            if (!children.some(({ id }) => id === selection.categoryId)
                || !activeBrands.some(({ id }) => id === selection.categoryId.slice(0, 9))) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Wybrana kategoria Bolmy jest niedostępna. Odśwież listę kategorii.');
            }
            categoryId = selection.categoryId;
        } else {
            const brands = activeBrands.filter(({ title }) => canonicalBrand(title) === canonicalBrand(product.brand));
            if (brands.length > 1) throw new AppError(ErrorNames.CONFLICT, 409, 'Marka ma kilka kategorii w tej gałęzi Bolmy. Wybierz kategorię ręcznie.');
            const models = children.filter(({ id, title }) => id.length === 12 && (
                (product.sourceIds.has(id) && activeBrands.some((brand) => id.startsWith(brand.id)))
                || (brands[0] && id.startsWith(brands[0].id) && product.modelTitles.has(normalizeName(title)))
            ));
            if (models.length > 1) throw new AppError(ErrorNames.CONFLICT, 409, 'Model ma kilka kategorii w tej gałęzi Bolmy. Wybierz kategorię ręcznie.');
            if (models[0]) categoryId = models[0].id;
            else {
                const brand = brands[0] ?? await createCategory(connection, branch, product.brand);
                categoryId = (await createCategory(connection, brand, product.modelCategory)).id;
            }
        }

        const [inserted] = await connection.execute<ResultSetHeader>({
            sql: `INSERT INTO products
                  (id_kat, tytul, opis, nr_kat, tresc, data, photo, pozycja_magazynowa, department_sign, quantity)
                  VALUES (?, ?, ?, ?, '', CURRENT_TIMESTAMP, '', ?, ?, ?)`,
            values: [categoryId, product.title, product.vehicle, product.sku,
                product.warehouseLocation, product.department, product.quantity], timeout,
        });
        await connection.execute({
            sql: 'INSERT INTO products_2_params (product_id, param_id, value) VALUES (?, 1, ?), (?, 2, ?)',
            values: [inserted.insertId, `${publication.length} cm`, inserted.insertId, `${publication.weight} kg`], timeout,
        });
        committingProductId = inserted.insertId;
        await connection.commit();
        connection.release();
        return String(inserted.insertId);
    } catch (error) {
        connection.destroy();
        if (committingProductId !== undefined) {
            // A lost response to COMMIT may still leave both the product and its parameters saved.
            const result = await bolmaDatabasePool.execute<RowDataPacket[]>({
                sql: 'SELECT id FROM products WHERE id = ? AND nr_kat = ?',
                values: [committingProductId, product.sku], timeout,
            }).catch(() => undefined);
            if (result?.[0].length) return String(committingProductId);
        }
        throw error;
    }
}

export async function deleteBolmaProduct(id: string): Promise<void> {
    const connection = await bolmaDatabasePool.getConnection();
    try {
        await connection.beginTransaction();
        await connection.execute({ sql: 'DELETE FROM products_2_params WHERE product_id = ?', values: [id], timeout });
        await connection.execute({ sql: 'DELETE FROM products WHERE id = ?', values: [id], timeout });
        await connection.commit();
        connection.release();
    } catch (error) {
        connection.destroy();
        throw error;
    }
}
