import { Prisma } from '@prisma/client';
import { env } from '../../config/env';
import { appWinston } from '../../config/logger/appWinston';
import { AppError, ErrorNames } from '../../errors/errorHandler';
import { BolmaImportRepository } from './repositories/bolmaImportRepository';
import { BolmaVehicleRepository } from './repositories/bolmaVehicleRepository';
import { checkBolmaConnection, readBolmaSourceRows } from '../bolma/adapters/bolmaProduct.adapter';
import { readCatalog } from '../bolma/vehicleCatalog';
import { parseBolmaProductRow } from './mapper/bolmaProduct.mapper';
import { ProductImportReport } from './report/imports.report';
import { findImportReportPath, getImportReportPath } from './uploads/imports.upload';
import { withBolmaCatalogLock } from '../bolma/bolma.lock';
import { OptimaImportRepository } from './repositories/optimaImportRepository';
import { isOptimaConfigured } from './config/optima.database';
import { bolmaImportConfiguration, optimaImportConfiguration } from './config/imports.config';
import type { ImportSource, BolmaConfiguration, ProductImportResult, OptimaConfiguration, ProductImportProgress, ProductImportCompletion } from './types/imports.types';

export class ImportsService {
    static async getOptimaStatus() {
        try {
            await OptimaImportRepository.checkConnection();
            return { status: 'ok', components: { database: 'ok' } } as const;
        } catch {
            return { status: 'error', components: { database: 'error' } } as const;
        }
    }

    static async getBolmaStatus() {
        try {
            await checkBolmaConnection();
            return { status: 'ok', components: { database: 'ok' } } as const;
        } catch {
            return { status: 'error', components: { database: 'error' } } as const;
        }
    }

    static getBolmaConfiguration(): BolmaConfiguration {
        return {
            ...bolmaImportConfiguration,
            isConfigured: Boolean(env.BOLMA_PRODUCTS_CATALOG_MYSQL_HOST && env.BOLMA_PRODUCTS_CATALOG_MYSQL_DATABASE
                && env.BOLMA_PRODUCTS_CATALOG_MYSQL_USERNAME && env.BOLMA_PRODUCTS_CATALOG_MYSQL_PASSWORD),
            sslEnabled: env.BOLMA_PRODUCTS_CATALOG_MYSQL_SSL,
        };
    }

    static async getImportReport(source: ImportSource, importId?: string) {
        const path = await findImportReportPath(source, importId);
        if (!path) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono gotowego raportu importu.');
        return path;
    }

    static async importBolmaProducts(userId: string, isDisconnected: () => boolean,
        onProgress: (progress: ProductImportProgress) => void): Promise<ProductImportCompletion> {
        return withBolmaCatalogLock(isDisconnected, async (token, ensureActive) => {
            const path = getImportReportPath('bolma', token);
            const report = await ProductImportReport.create(path, 'bolma');
            const counts: ProductImportProgress['counts'] = {
                created: 0, updated: 0, existing: 0, skipped: 0, conflict: 0, error: 0,
            };
            let total = 0;
            let processed = 0;
            let lastProgressAt = 0;
            const progress = (stage: ProductImportProgress['stage'], stageProcessed = processed, stageTotal = total) => {
                onProgress({ stage, total: stageTotal, processed: stageProcessed, counts: { ...counts } });
                lastProgressAt = Date.now();
            };
            let completed = false;
            let fatalError: string | undefined;
            try {
                progress('loading');
                await ensureActive();
                const rows = await readBolmaSourceRows();
                total = rows.length;
                const vehicles = readCatalog();
                progress('vehicles', 0, vehicles.length);
                const records = await BolmaVehicleRepository.synchronize(vehicles, userId, ensureActive, (checked) => {
                    if (Date.now() - lastProgressAt >= 200 || checked === vehicles.length) {
                        progress('vehicles', checked, vehicles.length);
                    }
                });
                await report.recordVehicles({ records, vehicles });
                await ensureActive();
                const dictionaries = await BolmaImportRepository.readDictionaries(vehicles);
                progress('updating');
                const latestRecordIndexBySku = new Map<string, number>();
                for (const [index, row] of rows.entries()) {
                    const sku = typeof row.nr_kat === 'string' ? row.nr_kat.trim() : '';
                    if (sku) latestRecordIndexBySku.set(sku, index);
                }
                for (const [index, raw] of rows.entries()) {
                    await ensureActive();
                    const sku = typeof raw.nr_kat === 'string' ? raw.nr_kat.trim() || null : null;
                    let result: ProductImportResult;
                    try {
                        const latestIndex = sku ? latestRecordIndexBySku.get(sku) : undefined;
                        if (latestIndex !== undefined && latestIndex !== index) {
                            result = { status: 'skipped', message: `Powielone SKU. Pominięto starszy rekord; wybrano ID Bolmy ${rows[latestIndex].id}.` };
                        } else {
                            result = await BolmaImportRepository.importRecord(parseBolmaProductRow(raw), dictionaries, userId);
                        }
                    } catch (error) {
                        const conflict = error instanceof Prisma.PrismaClientKnownRequestError
                            && (error.code === 'P2002' || error.code === 'P2034');
                        result = { status: conflict ? 'conflict' : 'error', message: conflict
                            ? 'Konflikt równoległego zapisu. Transakcja rekordu wycofana; ponów import po sprawdzeniu danych.'
                            : error instanceof Error ? error.message : String(error) };
                    }
                    // A failed report write stops the run; it must never be reported as a rolled-back product.
                    await report.record({ recordNumber: index + 1, sourceId: raw.id == null ? null : String(raw.id), sku, result });
                    counts[result.status]++;
                    processed++;
                    if (Date.now() - lastProgressAt >= 200 || processed === total) progress('updating');
                }
                completed = true;
            } catch (error) {
                fatalError = error instanceof Error ? error.message : String(error);
                appWinston.error(`Bolma import ${token} interrupted: ${fatalError}`);
            }
            progress('reporting');
            const summary = await report.finish(completed, fatalError);
            return { importId: token, summary, total, processed };
        });
    }

    static getOptimaConfiguration(): OptimaConfiguration {
        return { ...optimaImportConfiguration, isConfigured: isOptimaConfigured() };
    }

    static async importOptimaProducts(userId: string, isDisconnected: () => boolean,
        onProgress: (progress: ProductImportProgress) => void): Promise<ProductImportCompletion> {
        if (!isOptimaConfigured()) throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Uzupełnij konfigurację połączenia z bazą Optimy w .env backendu.');
        return withBolmaCatalogLock(isDisconnected, async (importId, ensureActive) => {
            const path = getImportReportPath('optima', importId);
            const report = await ProductImportReport.create(path, 'optima');
            const counts: ProductImportProgress['counts'] = {
                created: 0, updated: 0, existing: 0, skipped: 0, conflict: 0, error: 0,
            };
            let total = 0;
            let processed = 0;
            let completed = false;
            let fatalError: string | undefined;
            let lastProgressAt = 0;
            const progress = (stage: ProductImportProgress['stage']) => {
                onProgress({ stage, total, processed, counts: { ...counts } });
                lastProgressAt = Date.now();
            };
            try {
                progress('loading');
                await ensureActive();
                const skus = await OptimaImportRepository.readTargetSkus();
                total = skus.length;
                progress('updating');
                for (let offset = 0; offset < skus.length; offset += 500) {
                    await ensureActive();
                    const batch = skus.slice(offset, offset + 500);
                    const sourceRows = await OptimaImportRepository.readSourceRows(batch);
                    for (const sku of batch) {
                        await ensureActive();
                        const rows = sourceRows.get(sku) ?? [];
                        let result: ProductImportResult;
                        try {
                            result = await OptimaImportRepository.updateRecord(sku, rows, userId);
                        } catch (error) {
                            const conflict = error instanceof Prisma.PrismaClientKnownRequestError
                                && (error.code === 'P2002' || error.code === 'P2034');
                            result = { status: conflict ? 'conflict' : 'error', message: conflict
                                ? 'Konflikt równoległego zapisu. Transakcja produktu wycofana.'
                                : error instanceof Error ? error.message : String(error) };
                        }
                        // Progress advances only after the committed outcome has reached the journal.
                        await report.record({ recordNumber: processed + 1, sourceId: rows.length === 1 ? rows[0].sourceId : null, sku, result });
                        counts[result.status]++;
                        processed++;
                        if (Date.now() - lastProgressAt >= 200 || processed === total) progress('updating');
                    }
                }
                completed = true;
            } catch (error) {
                fatalError = error instanceof Error ? error.message : String(error);
                appWinston.error(`Optima import ${importId} interrupted: ${fatalError}`);
            }
            progress('reporting');
            const summary = await report.finish(completed, fatalError);
            return { importId, summary, total, processed };
        });
    }
}
