import { Prisma } from '@prisma/client';
import { env } from '../../config/env';
import { appWinston } from '../../config/logger/appWinston';
import { AppError, ErrorNames } from '../../errors/errorHandler';
import { BolmaImportRepository } from './repositories/bolmaImportRepository';
import { BolmaVehicleRepository } from './repositories/bolmaVehicleRepository';
import { readCatalog } from '../../shared/utils/vehicleCatalog';
import { parseBolmaProductRow } from './mapper/bolmaProduct.mapper';
import { ProductImportReport } from './report/imports.report';
import { findImportReportPath, getImportReportPath } from './uploads/imports.upload';
import { withProductImportLock } from './utils/imports.lock';
import { OptimaImportRepository } from './repositories/optimaImportRepository';
import { isOptimaConfigured } from './config/optima.database';
import { bolmaImportConfiguration, optimaImportConfiguration } from './config/imports.config';
import type { BolmaConfiguration, ProductImportResult, OptimaConfiguration, OptimaImportProgress, OptimaImportCompletion } from './types/imports.types';

export class ImportsService {
    static async getBolmaStatus() {
        try {
            await BolmaImportRepository.checkConnection();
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

    static async getLatestBolmaReport() {
        const path = await findImportReportPath('bolma');
        if (!path) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie ma jeszcze raportu importu Bolmy.');
        return path;
    }

    static async importBolmaProducts(userId: string, isDisconnected: () => boolean) {
        return withProductImportLock(isDisconnected, async (token, ensureActive) => {
            const path = getImportReportPath('bolma', token);
            const report = await ProductImportReport.create(path, 'bolma');
            let completed = false;
            let fatalError: string | undefined;
            try {
                await ensureActive();
                const rows = await BolmaImportRepository.readSourceRows();
                const vehicles = readCatalog();
                const records = await BolmaVehicleRepository.synchronize(vehicles, userId, ensureActive);
                await report.recordVehicles({ records, vehicles });
                await ensureActive();
                const dictionaries = await BolmaImportRepository.readDictionaries(vehicles);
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
                }
                completed = true;
            } catch (error) {
                fatalError = error instanceof Error ? error.message : String(error);
                appWinston.error(`Bolma import ${token} interrupted: ${fatalError}`);
            }
            await report.finish(completed, fatalError);
            return path;
        });
    }

    static getOptimaConfiguration(): OptimaConfiguration {
        return { ...optimaImportConfiguration, isConfigured: isOptimaConfigured() };
    }

    static async getOptimaReport(importId?: string) {
        const path = await findImportReportPath('optima', importId);
        if (!path) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono gotowego raportu importu Optimy.');
        return path;
    }

    static async importOptimaProducts(userId: string, isDisconnected: () => boolean,
        onProgress: (progress: OptimaImportProgress) => void): Promise<OptimaImportCompletion> {
        if (!isOptimaConfigured()) throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Uzupełnij konfigurację połączenia z bazą Optimy w .env backendu.');
        return withProductImportLock(isDisconnected, async (importId, ensureActive) => {
            const path = getImportReportPath('optima', importId);
            const report = await ProductImportReport.create(path, 'optima');
            const counts: OptimaImportProgress['counts'] = {
                created: 0, updated: 0, existing: 0, skipped: 0, conflict: 0, error: 0,
            };
            let total = 0;
            let processed = 0;
            let completed = false;
            let fatalError: string | undefined;
            let lastProgressAt = 0;
            const progress = (stage: OptimaImportProgress['stage']) => {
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
