import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { appWinston } from '../../../config/logger/appWinston';
import { createAuditLog } from '../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { BolmaService } from '../../bolma/bolma.service';
import type { BolmaProductListing } from '../../bolma/types/bolma.product.types';
import { withBolmaCatalogLock } from '../../bolma/bolma.lock';
import { BolmaPendingFieldsSchema, BolmaProductUpdateSchema, type BolmaProductUpdate, type BolmaPublicationDTO } from '../../bolma/schemas/bolma.schema';
import { ProductRepository } from '../repositories/productRepository';
import type { CreateProductDTO, UpdateProductDetailsDTO, UpdateProductDTO } from '../types/product.request.types';
import type { ProductResponse } from '../types/product.response.types';
import type { ProductRecord } from '../types/product.types';

type BolmaProduct = Pick<ProductResponse, 'id' | 'sku' | 'updatedAt' | 'customName' | 'price' | 'department' | 'warehouseLocation' | 'length' | 'weight'>
    & { bolmaListings: { externalId: string }[] };

export class ProductBolmaService {
    static validateFitments(
        added: NonNullable<CreateProductDTO['productFitments']>, publication?: BolmaPublicationDTO, existing?: ProductRecord,
    ) {
        if (!publication && !(added.length && existing?.bolmaListings.length)) return;
        const linked = new Set(existing?.bolmaListings.flatMap(({ fitments }) => fitments.map(({ productFitmentId }) => productFitmentId)));
        const missing = existing?.productFitments.filter(({ id }) => !linked.has(id)).map(({ carModel, carGeneration }) => ({
            carModelId: carModel?.id, carGenerationId: carGeneration?.id ?? null,
        })) ?? [];
        const required = [...missing, ...added];
        if (!publication || publication.fitments.length !== required.length
            || !required.every((item) => publication.fitments.some(({ carModelId, carGenerationId }) =>
                carModelId === item.carModelId && carGenerationId === item.carGenerationId))) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Przypisz osobną kategorię Bolmy do każdego dopasowania bez wpisu.');
        }
    }

    static async withPublication<T>(
        product: CreateProductDTO, publication: BolmaPublicationDTO, existing: ProductResponse['bolmaListings'],
        save: (listings: BolmaProductListing[]) => Promise<T>,
    ) {
        return withBolmaCatalogLock(() => false, async (_token, ensureActive) => {
            await ensureActive();
            const department = await ProductRepository.findActiveDepartment(product.departmentId);
            const bolmaListings = await BolmaService.createProducts(publication, {
                sku: product.sku, title: product.customName, warehouseLocation: product.warehouseLocation,
                length: product.length, weight: product.weight,
                department: department?.shortcut, grossPrice: product.price, quantity: product.quantity ?? 0,
            }, existing);
            try {
                await ensureActive();
                return await save(bolmaListings);
            } catch (error) {
                const ids = bolmaListings.map(({ externalId }) => externalId);
                try {
                    if (!await ProductRepository.findBolmaProductLink(ids)) await BolmaService.deleteProducts(ids, product.sku);
                } catch (cleanupError) {
                    appWinston.error(`Nie udało się uzgodnić zapisu produktu ${product.sku} z wpisami Bolmy ${ids.join(', ')}.`, cleanupError);
                }
                throw error;
            }
        });
    }

    static async prepareUpdate(
        existingProduct: ProductResponse,
        data: Omit<UpdateProductDTO, 'productFitments'> | UpdateProductDetailsDTO,
        { userId, pendingFields }: {
            userId?: string;
            pendingFields?: ProductRecord['bolmaPendingFields'];
        },
    ): Promise<string[] | undefined> {
        if (existingProduct.isLegacy || !existingProduct.bolmaListings.length) return;

        let changes: { [K in keyof BolmaProductUpdate]?: BolmaProductUpdate[K] | null } = {};
        if (pendingFields !== undefined && existingProduct.bolmaSyncStatus === 'FAILED') {
            changes = this.pendingValues(existingProduct, pendingFields);
        }
        if (data.price !== undefined && data.price !== existingProduct.price?.toNumber()) changes.grossPrice = data.price;
        if (data.customName !== undefined && data.customName !== existingProduct.customName) changes.title = data.customName;
        if (data.warehouseLocation !== undefined && data.warehouseLocation !== existingProduct.warehouseLocation) {
            changes.warehouseLocation = data.warehouseLocation;
        }
        if (data.departmentId !== undefined && data.departmentId !== existingProduct.department?.id) {
            changes.department = data.departmentId ? (await ProductRepository.findActiveDepartment(data.departmentId))?.shortcut ?? null : null;
        }
        for (const field of ['length', 'weight'] as const) {
            if (data[field] !== undefined && data[field] !== existingProduct[field]?.toNumber()) changes[field] = data[field];
        }
        if (!Object.keys(changes).length) return;
        if (!userId) throw new AppError(ErrorNames.FORBIDDEN, 403, 'Zmiana danych Bolmy wymaga uprawnień do edycji integracji.');
        const parsed = BolmaProductUpdateSchema.safeParse(changes);
        if (!parsed.success) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Sprawdź nazwę, cenę, lokalizację, skrót działu (do 2 znaków), długość i wagę dla Bolmy.');
        return Object.keys(parsed.data);
    }

    private static pendingValues(product: BolmaProduct, fields: unknown) {
        const pending = BolmaPendingFieldsSchema.safeParse(fields);
        if (!pending.success) throw new AppError(ErrorNames.CONFLICT, 409, 'Nie udało się odczytać oczekującej aktualizacji Bolmy.');
        const values = {
            title: product.customName,
            grossPrice: product.price?.toNumber() ?? null,
            department: product.department?.shortcut ?? null,
            warehouseLocation: product.warehouseLocation,
            length: product.length?.toNumber() ?? null,
            weight: product.weight?.toNumber() ?? null,
        } satisfies { [K in keyof BolmaProductUpdate]-?: BolmaProductUpdate[K] | null };
        return Object.fromEntries(pending.data.map((field) => [field, values[field]]));
    }

    static async retryUpdate(product: ProductResponse, userId: string) {
        if (!product.canRetryBolmaUpdate) throw new AppError(ErrorNames.CONFLICT, 409, 'Nie ma aktualizacji Bolmy do ponowienia.');
        const [reserved] = await ProductRepository.reserveBolmaRetry(product.id, product.updatedAt);
        if (!reserved) throw new AppError(ErrorNames.CONFLICT, 409, 'Aktualizacja Bolmy jest w toku lub nie wymaga ponowienia. Odśwież produkt.');
        await this.syncListings({ ...product, updatedAt: reserved.updatedAt }, reserved.bolmaPendingFields, userId);
    }

    static async syncListings(
        product: BolmaProduct, fields: unknown, userId?: string,
    ) {
        const ids = product.bolmaListings.map(({ externalId }) => externalId);
        let message: string | null = null;
        try {
            const update = BolmaProductUpdateSchema.parse(this.pendingValues(product, fields));
            await BolmaService.updateProducts(ids, product.sku, update);
        } catch (error) {
            appWinston.error(`Nie udało się zaktualizować wpisów Bolmy dla produktu ${product.id}.`, error);
            message = error instanceof AppError ? error.message : 'Nie udało się potwierdzić aktualizacji wpisów Bolmy. Ponów synchronizację.';
        }
        const saved = await ProductRepository.finishBolmaUpdate(product.id, product.updatedAt, message);
        if (!saved.count) return;
        await createAuditLog({
            userId, entityName: ENTITIES.PRODUCT, entityId: product.id, action: ACTIONS.UPDATE,
            operationStatus: message ? 'FAILED' : 'SUCCESS', comment: message ?? 'Zaktualizowano wpisy produktu w Bolmie.',
            dataBefore: { externalIds: ids }, dataAfter: { externalIds: ids, lastError: message },
        });
    }
}
