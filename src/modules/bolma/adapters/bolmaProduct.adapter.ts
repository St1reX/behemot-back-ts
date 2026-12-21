import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { env } from '../../../config/env';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { canonicalBrand, normalizeName } from '../vehicleCatalog';
import { bolmaDatabasePool } from '../config/database';
import type { BolmaProductInput, BolmaProductListing, BolmaProductVehicle } from '../types/bolma.product.types';
import type { BolmaProductUpdate, BolmaPublicationDTO } from '../schemas/bolma.schema';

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
    const sourceFilter = "p.status = 1 AND LEFT(p.id_kat, 6) IN ('001001', '001004')";
    const [rows] = await bolmaDatabasePool.query<RowDataPacket[]>({
        sql: `SELECT CAST(p.id AS CHAR) AS id, p.nr_kat, p.tytul, p.id_kat, p.pozycja_magazynowa, p.department_sign
            FROM products p WHERE ${sourceFilter} ORDER BY p.id ASC`,
        timeout,
    });
    const [params] = await bolmaDatabasePool.query<RowDataPacket[]>({
        sql: `SELECT CAST(pp.product_id AS CHAR) AS product_id, pp.param_id, pp.value
            FROM products_2_params pp JOIN products p ON p.id = pp.product_id
            WHERE ${sourceFilter} AND pp.param_id IN (1, 2, 4) ORDER BY pp.id ASC`,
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

async function resolveCategory(connection: PoolConnection, vehicle: BolmaProductVehicle) {
    const selection = vehicle.category;
    const branchId = selection.action === 'create' ? selection.branchId : selection.categoryId.slice(0, 6);
    const [roots] = await connection.execute<(RowDataPacket & BolmaCategory)[]>({
        sql: `SELECT id_kat AS id, tytul AS title, tytul_seo AS slug FROM categories
              WHERE id_kat = ? AND code = 'pl_pl' AND status = 1 AND type = 2 FOR UPDATE`,
        values: [branchId], timeout,
    });
    const branch = roots[0];
    if (!branch) throw new AppError(ErrorNames.CONFLICT, 409, 'Wybrana gałąź katalogu Bolmy jest niedostępna.');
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
        const brands = activeBrands.filter(({ title }) => canonicalBrand(title) === canonicalBrand(vehicle.brand));
        if (brands.length > 1) throw new AppError(ErrorNames.CONFLICT, 409, 'Marka ma kilka kategorii w tej gałęzi Bolmy. Wybierz kategorię ręcznie.');
        const models = children.filter(({ id, title }) => id.length === 12 && (
            (vehicle.sourceIds.has(id) && activeBrands.some((brand) => id.startsWith(brand.id)))
            || (brands[0] && id.startsWith(brands[0].id) && vehicle.modelTitles.has(normalizeName(title)))
        ));
        if (models.length > 1) throw new AppError(ErrorNames.CONFLICT, 409, 'Model ma kilka kategorii w tej gałęzi Bolmy. Wybierz kategorię ręcznie.');
        if (models[0]) categoryId = models[0].id;
        else {
            const brand = brands[0] ?? await createCategory(connection, branch, vehicle.brand);
            categoryId = (await createCategory(connection, brand, vehicle.modelCategory)).id;
        }
    }
    return categoryId;
}

export async function createBolmaProducts(
    product: BolmaProductInput & { title: string; department: string },
    vehicles: BolmaProductVehicle[],
    publication: Pick<BolmaPublicationDTO, 'length' | 'weight'>,
    existing: Pick<BolmaProductListing, 'externalId' | 'categoryId'>[],
): Promise<BolmaProductListing[]> {
    const connection = await bolmaDatabasePool.getConnection();
    const listings: BolmaProductListing[] = [];
    let committing = false;
    try {
        await connection.beginTransaction();
        const [duplicates] = await connection.execute<(RowDataPacket & { id: number; id_kat: string; nr_kat: string })[]>({
            sql: 'SELECT id, id_kat, nr_kat FROM products WHERE TRIM(nr_kat) = ?', values: [product.sku], timeout,
        });
        if (!existing.length && duplicates.length) throw new AppError(ErrorNames.CONFLICT, 409, 'Produkt z tym SKU jest już w katalogu Bolmy.');
        if (duplicates.length !== existing.length || duplicates.some((row) => row.nr_kat !== product.sku
            || !existing.some(({ externalId, categoryId }) => externalId === String(row.id) && categoryId === row.id_kat))) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Wpisy dla tego SKU w Bolmie nie odpowiadają powiązaniom produktu. Sprawdź ID i kategorie.');
        }

        const categories = new Set(existing.map(({ categoryId }) => categoryId));
        for (const vehicle of vehicles) {
            const categoryId = await resolveCategory(connection, vehicle);
            if (categories.has(categoryId)) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Każde dopasowanie wymaga osobnej kategorii Bolmy.');
            }
            categories.add(categoryId);
            const [inserted] = await connection.execute<ResultSetHeader>({
                sql: `INSERT INTO products
                      (id_kat, tytul, opis, nr_kat, tresc, data, photo, pozycja_magazynowa, department_sign, klasa, quantity)
                      VALUES (?, ?, ?, ?, '', CURRENT_TIMESTAMP, '', ?, ?, ?, ?)`,
                values: [categoryId, product.title, `${vehicle.brand} ${vehicle.modelCategory}`.toUpperCase(), product.sku,
                    product.warehouseLocation, product.department, product.grossPrice.toFixed(2), product.quantity], timeout,
            });
            await connection.execute({
                sql: 'INSERT INTO products_2_params (product_id, param_id, value) VALUES (?, 1, ?), (?, 2, ?)',
                values: [inserted.insertId, `${publication.length} cm`, inserted.insertId, `${publication.weight} kg`], timeout,
            });
            listings.push({
                externalId: String(inserted.insertId), categoryId,
                carModelId: vehicle.carModelId, carGenerationId: vehicle.carGenerationId,
            });
        }
        committing = true;
        await connection.commit();
        connection.release();
        return listings;
    } catch (error) {
        if (!committing) await connection.rollback().catch(() => undefined);
        connection.destroy();
        if (committing) {
            // COMMIT can succeed even when the response is lost.
            const result = await bolmaDatabasePool.query<RowDataPacket[]>({
                sql: 'SELECT id FROM products WHERE id IN (?) AND BINARY nr_kat = ?',
                values: [listings.map(({ externalId }) => externalId), product.sku], timeout,
            }).catch(() => undefined);
            if (result?.[0].length === listings.length) return listings;
        }
        throw error;
    }
}

export async function updateBolmaProducts(ids: string[], sku: string, changes: BolmaProductUpdate, ensureActive: () => Promise<void>) {
    const connection = await bolmaDatabasePool.getConnection();
    try {
        await connection.beginTransaction();
        const targets = ids.map(() => '?').join(', ');
        const [rows] = await connection.execute<(RowDataPacket & { id: number; nr_kat: string })[]>({
            sql: `SELECT id, nr_kat FROM products WHERE id IN (${targets}) FOR UPDATE`, values: ids, timeout,
        });
        if (rows.length !== ids.length || rows.some(({ id, nr_kat }) => nr_kat !== sku || !ids.includes(String(id)))) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Brakuje wpisu w Bolmie lub jego SKU nie odpowiada produktowi. Sprawdź powiązania.');
        }
        const fields = [
            ['tytul', changes.title], ['pozycja_magazynowa', changes.warehouseLocation],
            ['department_sign', changes.department], ['klasa', changes.grossPrice?.toFixed(2)],
        ].filter((entry) => entry[1] !== undefined);
        if (fields.length) {
            const assignments = fields.map(([name]) => `${name} = ?`).join(', ');
            const [result] = await connection.execute<ResultSetHeader>({
                sql: `UPDATE products SET ${assignments} WHERE id IN (${targets})`,
                values: [...fields.map(([, value]) => value), ...ids], timeout,
            });
            if (result.warningStatus) throw new AppError(ErrorNames.CONFLICT, 409, 'Bolma zgłosiła ostrzeżenie przy zapisie danych produktu.');
        }
        for (const [paramId, value, unit] of [[1, changes.length, 'cm'], [2, changes.weight, 'kg']] as const) {
            if (value === undefined) continue;
            const expected = `${value} ${unit}`;
            await connection.execute({
                sql: `UPDATE products_2_params SET value = ? WHERE param_id = ? AND product_id IN (${targets})`,
                values: [expected, paramId, ...ids], timeout,
            });
            const [params] = await connection.execute<(RowDataPacket & { product_id: number; value: string })[]>({
                sql: `SELECT product_id, value FROM products_2_params WHERE param_id = ? AND product_id IN (${targets}) FOR UPDATE`,
                values: [paramId, ...ids], timeout,
            });
            if (params.length !== ids.length || new Set(params.map(({ product_id }) => product_id)).size !== ids.length
                || params.some((row) => row.value !== expected)) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Nie udało się potwierdzić wymiarów wszystkich wpisów Bolmy.');
            }
        }
        await ensureActive();
        await connection.commit();
        connection.release();
    } catch (error) {
        await connection.rollback().catch(() => undefined);
        connection.destroy();
        throw error;
    }
}

export async function deleteBolmaProducts(ids: string[], sku: string): Promise<void> {
    if (!ids.length) return;
    const connection = await bolmaDatabasePool.getConnection();
    try {
        await connection.beginTransaction();
        const placeholders = ids.map(() => '?').join(', ');
        const [rows] = await connection.execute<(RowDataPacket & { id: number; nr_kat: string })[]>({
            sql: `SELECT id, nr_kat FROM products WHERE id IN (${placeholders}) FOR UPDATE`, values: ids, timeout,
        });
        if (rows.some((row) => row.nr_kat !== sku || !ids.includes(String(row.id)))) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'ID lub SKU wpisu Bolmy nie odpowiada produktowi. Nie usunięto żadnego wpisu Bolmy.');
        }
        // Already missing rows require no action on a retry.
        if (rows.length) {
            const found = rows.map(({ id }) => id);
            const targets = found.map(() => '?').join(', ');
            await connection.execute({
                sql: `DELETE FROM products_2_params WHERE product_id IN (${targets})`, values: found, timeout,
            });
            const [removed] = await connection.execute<ResultSetHeader>({
                sql: `DELETE FROM products WHERE id IN (${targets}) AND BINARY nr_kat = ?`, values: [...found, sku], timeout,
            });
            if (removed.affectedRows !== found.length) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Nie udało się usunąć wszystkich wpisów Bolmy.');
            }
        }
        await connection.commit();
        connection.release();
    } catch (error) {
        await connection.rollback().catch(() => undefined);
        connection.destroy();
        throw error;
    }
}
