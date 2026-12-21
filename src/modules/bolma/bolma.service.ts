import { appWinston } from '../../config/logger/appWinston';
import { AppError, ErrorNames } from '../../errors/errorHandler';
import { CarGenerationRepository } from '../carGeneration/repositories/carGenerationRepository';
import { CarModelRepository } from '../carModel/repositories/carModelRepository';
import { createBolmaProducts, deleteBolmaProducts, readBolmaCategories, updateBolmaProducts } from './adapters/bolmaProduct.adapter';
import type { BolmaProductUpdate, BolmaPublicationDTO } from './schemas/bolma.schema';
import { withBolmaCatalogLock } from './bolma.lock';
import type { BolmaProductInput } from './types/bolma.product.types';
import type { BolmaCategoryOptions } from './types/bolma.response.types';
import { canonicalBrand, normalizeName, readCatalog } from './vehicleCatalog';

export class BolmaService {
    private static async getVehicle(carModelId: string, carGenerationId?: string | null, catalog = readCatalog()) {
        const [model, generation] = await Promise.all([
            CarModelRepository.findById(carModelId),
            carGenerationId ? CarGenerationRepository.findById(carGenerationId) : null,
        ]);
        if (!model || (carGenerationId && generation?.carModel.id !== model.id)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Sprawdź model i roczniki pojazdu dla Bolmy.');
        }
        const brand = model.carBrand.name;
        const modelName = normalizeName(model.name);
        const year = generation ? ` ${generation.startProduction}-${generation.endProduction ?? ''}` : '';
        const shortYear = generation ? ` ${String(generation.startProduction).slice(-2)}-${String(generation.endProduction ?? '').slice(-2)}` : '';
        const modelCategory = model.name + year;
        const modelTitles = new Set([normalizeName(modelCategory), normalizeName(model.name + shortYear)]);
        const sourceIds = new Set(catalog.filter((vehicle) => vehicle.brand === canonicalBrand(brand) && vehicle.model === modelName
            && vehicle.startProduction === (generation?.startProduction ?? null)
            && vehicle.endProduction === (generation?.endProduction ?? null)).flatMap(({ sourceIds }) => sourceIds));
        return { brand, modelCategory, modelTitles, sourceIds };
    }

    static async getCategoryOptions(carModelId: string, carGenerationId?: string): Promise<BolmaCategoryOptions> {
        const [{ brand, modelTitles, sourceIds }, rows] = await Promise.all([
            this.getVehicle(carModelId, carGenerationId),
            readBolmaCategories().catch((error: unknown) => {
                appWinston.error('Nie udało się odczytać kategorii Bolmy.', error);
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Nie udało się odczytać kategorii Bolmy.');
            }),
        ]);
        const byId = new Map(rows.map((row) => [row.id, row]));
        const branches = rows.filter(({ id }) => id.length === 6).map(({ id, title }) => ({ id, label: title }));
        const brandName = canonicalBrand(brand);
        const matches: string[] = [];
        const categories = rows.flatMap(({ id, title }) => {
            if (id.length !== 12) return [];
            const parent = byId.get(id.slice(0, 9));
            const branch = byId.get(id.slice(0, 6));
            if (!parent || !branch) return [];
            if (sourceIds.has(id) || (canonicalBrand(parent.title) === brandName && modelTitles.has(normalizeName(title)))) matches.push(id);
            return [{ id, label: `${parent.title} · ${title} (${branch.title})` }];
        }).sort((left, right) => left.label.localeCompare(right.label, 'pl'));
        return { categories, branches, matchedCategoryId: matches.length === 1 ? matches[0] : null };
    }

    static async createProducts(publication: BolmaPublicationDTO, product: BolmaProductInput, existing: { externalId: string; categoryId: string }[] = []) {
        const title = product.title?.trim();
        if (!title) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Do dodania produktu do Bolmy podaj nazwę produktu.');
        }
        const department = product.department?.trim().toUpperCase();
        if (product.sku.length > 50 || product.warehouseLocation.length > 1000 || !department || department.length > 2) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Bolma wymaga SKU do 50 znaków, lokalizacji do 1000 znaków i skrótu działu do 2 znaków.');
        }
        const catalog = readCatalog();
        const vehicles = await Promise.all(publication.fitments.map(async (fitment) => {
            const vehicle = await this.getVehicle(fitment.carModelId, fitment.carGenerationId, catalog);
            // Creating a dedicated category must not reuse a shared legacy category.
            if (fitment.category.action === 'create') {
                for (const id of vehicle.sourceIds) {
                    if (catalog.filter((entry) => entry.sourceIds.includes(id)).length > 1) vehicle.sourceIds.delete(id);
                }
            }
            return { ...fitment, ...vehicle };
        }));
        try {
            return await createBolmaProducts({ ...product, title, department }, vehicles, publication, existing);
        } catch (error) {
            if (error instanceof AppError) throw error;
            appWinston.error(`Nie udało się zapisać produktu ${product.sku} w Bolmie.`, error);
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Nie udało się zapisać produktu w Bolmie.');
        }
    }

    static async updateProducts(ids: string[], sku: string, changes: BolmaProductUpdate) {
        if (!ids.length) throw new AppError(ErrorNames.CONFLICT, 409, 'Brak wpisów Bolmy do aktualizacji.');
        await withBolmaCatalogLock(() => false, async (_token, ensureActive) => {
            await ensureActive();
            await updateBolmaProducts(ids, sku, changes, ensureActive);
        });
    }

    static async deleteProducts(ids: string[], sku: string): Promise<void> {
        try {
            await deleteBolmaProducts(ids, sku);
        } catch (error) {
            if (error instanceof AppError) throw error;
            appWinston.error(`Nie udało się potwierdzić usunięcia wpisów ${ids.join(', ')} z Bolmy.`, error);
            throw new AppError(ErrorNames.CONFLICT, 409, 'Nie udało się potwierdzić usunięcia produktu z Bolmy. Ponów operację.');
        }
    }
}
