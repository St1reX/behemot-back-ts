import type { NextFunction, Request, Response } from 'express';
import { ImportsService } from './imports.service';
import { ProductImportRequestSchema, ImportReportParamsSchema } from './schemas/imports.schema';
import type { ImportSource, ProductImportEvent } from './types/imports.types';
import { appWinston } from '../../config/logger/appWinston';
import { createNdjsonStream } from '../../shared/utils/ndjsonStream';

export class ImportsController {
    static async getOptimaStatus(_req: Request, res: Response, next: NextFunction) {
        try {
            const status = await ImportsService.getOptimaStatus();
            res.setHeader('Cache-Control', 'no-store');
            res.status(status.status === 'ok' ? 200 : 503).json(status);
        } catch (error) {
            next(error);
        }
    }

    static async getBolmaStatus(_req: Request, res: Response, next: NextFunction) {
        try {
            const status = await ImportsService.getBolmaStatus();
            res.setHeader('Cache-Control', 'no-store');
            res.status(status.status === 'ok' ? 200 : 503).json(status);
        } catch (error) {
            next(error);
        }
    }

    static getBolmaConfiguration(_req: Request, res: Response) {
        res.setHeader('Cache-Control', 'no-store');
        res.json(ImportsService.getBolmaConfiguration());
    }

    static getOptimaConfiguration(_req: Request, res: Response) {
        res.setHeader('Cache-Control', 'no-store');
        res.json(ImportsService.getOptimaConfiguration());
    }

    static importBolmaProducts(req: Request, res: Response, next: NextFunction) {
        return ImportsController.importProducts('bolma', req, res, next);
    }

    static importOptimaProducts(req: Request, res: Response, next: NextFunction) {
        return ImportsController.importProducts('optima', req, res, next);
    }

    static downloadBolmaReport(req: Request, res: Response, next: NextFunction) {
        return ImportsController.downloadReport('bolma', req, res, next);
    }

    static downloadOptimaReport(req: Request, res: Response, next: NextFunction) {
        return ImportsController.downloadReport('optima', req, res, next);
    }

    private static async importProducts(source: ImportSource, req: Request, res: Response, next: NextFunction) {
        const stream = createNdjsonStream<ProductImportEvent>(res, { type: 'heartbeat' });
        try {
            ProductImportRequestSchema.parse(req.body);
            const run = source === 'bolma' ? ImportsService.importBolmaProducts : ImportsService.importOptimaProducts;
            const result = await run(req.user!.id, stream.isDisconnected,
                (progress) => stream.send({ type: 'progress', ...progress }, true));
            stream.send({ type: 'complete', ...result });
            stream.end();
        } catch (error) {
            if (!stream.isDisconnected()) {
                if (!res.headersSent) next(error);
                else {
                    appWinston.error(`${source} import stream failed: ${error instanceof Error ? error.message : String(error)}`);
                    stream.send({ type: 'error', message: 'Nie udało się zakończyć importu lub przygotować raportu. Sprawdź najnowszy raport i audyt przed ponowieniem.' });
                    stream.end();
                }
            }
        } finally {
            stream.dispose();
        }
    }

    private static async downloadReport(source: ImportSource, req: Request, res: Response, next: NextFunction) {
        try {
            const importId = req.params.importId ? ImportReportParamsSchema.parse(req.params).importId : undefined;
            const path = await ImportsService.getImportReport(source, importId);
            res.setHeader('Cache-Control', 'no-store');
            res.download(path, (error) => { if (error && !res.headersSent) next(error); });
        } catch (error) {
            next(error);
        }
    }
}
