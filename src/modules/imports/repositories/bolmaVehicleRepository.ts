import { Prisma, OperationStatus } from '@prisma/client';
import { prisma } from '../../../config/database';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { canonicalBrand, normalizeName } from '../../../shared/utils/vehicleCatalog';
import type { SeedVehicle } from '../../../shared/utils/vehicleCatalog';
import type { BolmaVehicleSyncRecord } from '../types/imports.types';

function indexByUniqueKey<T>(items: T[], getKey: (item: T) => string, label: string): Map<string, T> {
    const result = new Map<string, T>();
    for (const item of items) {
        const key = getKey(item);
        if (result.has(key)) throw new Error(`Niejednoznaczne istniejące dane (${label}): ${key}. Import przerwany.`);
        result.set(key, item);
    }
    return result;
}

export class BolmaVehicleRepository {
    static async synchronize(vehicles: SeedVehicle[], userId: string, ensureActive: () => Promise<void>,
        onProgress: (processed: number) => void) {
        const records = await prisma.$transaction(async (tx): Promise<BolmaVehicleSyncRecord[]> => {
            const existingBrands = await tx.carBrand.findMany({
                where: { deletedAt: null },
                include: { models: {
                    where: { deletedAt: null },
                    include: { carGenerations: { where: { deletedAt: null } } },
                } },
            });
            const brands = indexByUniqueKey(existingBrands, (brand) => canonicalBrand(brand.name), 'marki');
            const models = indexByUniqueKey(existingBrands.flatMap((brand) => brand.models),
                (model) => JSON.stringify([model.carBrandId, normalizeName(model.name)]), 'modele');
            const generationKey = (modelId: string, start: number, end: number | null) => JSON.stringify([modelId, start, end]);
            const generations = indexByUniqueKey(existingBrands.flatMap((brand) =>
                brand.models.flatMap((model) => model.carGenerations)),
            (generation) => generationKey(generation.carModelId, generation.startProduction, generation.endProduction), 'generacje');
            const records: BolmaVehicleSyncRecord[] = [];
            const reportedRecords = new Set<string>();
            async function record(record: BolmaVehicleSyncRecord) {
                const key = `${record.entity}:${record.id}`;
                if (reportedRecords.has(key)) return;
                reportedRecords.add(key);
                records.push(record);
                if (record.status === 'created') {
                    const entityName = { brands: ENTITIES.CAR_BRAND, models: ENTITIES.CAR_MODEL,
                        generations: ENTITIES.CAR_GENERATION }[record.entity];
                    await tx.log.create({ data: {
                        userId, entityName, entityId: record.id, action: ACTIONS.CREATE,
                        operationStatus: OperationStatus.SUCCESS, comment: 'Synchronizacja katalogu pojazdów Bolmy.',
                        dataBefore: Prisma.DbNull, dataAfter: { ...record },
                    } });
                }
            }

            for (const [index, vehicle] of vehicles.entries()) {
                await ensureActive();
                onProgress(index);
                let brand = brands.get(vehicle.brand);
                const brandStatus = brand ? 'existing' : 'created';
                if (!brand) {
                    const record = await tx.carBrand.create({ data: { name: vehicle.brand } });
                    brand = { ...record, models: [] };
                    brands.set(vehicle.brand, brand);
                }
                await record({ entity: 'brands', id: brand.id, brand: vehicle.brand, model: null,
                    startProduction: null, endProduction: null, status: brandStatus });
                if (!vehicle.model) continue;
                const modelKey = JSON.stringify([brand.id, vehicle.model]);
                let model = models.get(modelKey);
                const modelStatus = model ? 'existing' : 'created';
                if (!model) {
                    const record = await tx.carModel.create({ data: { name: vehicle.model, carBrandId: brand.id } });
                    model = { ...record, carGenerations: [] };
                    models.set(modelKey, model);
                }
                await record({ entity: 'models', id: model.id, brand: vehicle.brand, model: vehicle.model,
                    startProduction: null, endProduction: null, status: modelStatus });
                if (vehicle.startProduction === null) continue;
                const key = generationKey(model.id, vehicle.startProduction, vehicle.endProduction);
                let generation = generations.get(key);
                const generationStatus = generation ? 'existing' : 'created';
                if (!generation) {
                    generation = await tx.carGeneration.create({ data: {
                        carModelId: model.id,
                        startProduction: vehicle.startProduction,
                        endProduction: vehicle.endProduction,
                    } });
                    generations.set(key, generation);
                }
                await record({ entity: 'generations', id: generation.id, brand: vehicle.brand, model: vehicle.model,
                    startProduction: vehicle.startProduction, endProduction: vehicle.endProduction, status: generationStatus });
            }
            await ensureActive();
            return records;
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 120000 });
        onProgress(vehicles.length);
        return records;
    }
}
