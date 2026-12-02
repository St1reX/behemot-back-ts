import type { NextFunction, Request, Response } from 'express';
import { ImportsService } from './imports.service';
import { ProductImportRequestSchema, OptimaReportParamsSchema } from './schemas/imports.schema';
import type { OptimaImportEvent } from './types/imports.types';
import { appWinston } from '../../config/logger/appWinston';

export class ImportsController {
    static getOptimaConfiguration(_req: Request, res: Response) {
        res.setHeader('Cache-Control', 'no-store');
        res.json(ImportsService.getOptimaConfiguration());
    }

    static async importOptimaProducts(req: Request, res: Response, next: NextFunction) {
        let disconnected = false;
        const onClose = () => {
            disconnected = true;
        };
        res.on('close', onClose);
        res.on('error', onClose);
        res.setTimeout(0);
        const send = (event: OptimaImportEvent) => {
            if (disconnected || res.writableEnded) return;
            if (res.writableNeedDrain && (event.type === 'progress' || event.type === 'heartbeat'))
                return;
            if (!res.headersSent) {
                res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
                res.setHeader('Cache-Control', 'no-store, no-transform');
                res.setHeader('X-Accel-Buffering', 'no');
                res.flushHeaders();
            }
            res.write(`${JSON.stringify(event)}\n`);
        };
        const heartbeat = setInterval(() => {
            if (res.headersSent) send({ type: 'heartbeat' });
        }, 15_000);
        heartbeat.unref();
        try {
            ProductImportRequestSchema.parse(req.body);
            const result = await ImportsService.importOptimaProducts(
                req.user!.id,
                () => disconnected,
                (progress) => send({ type: 'progress', ...progress }),
            );
            send({ type: 'complete', ...result });
            if (!disconnected) res.end();
        } catch (error) {
            if (!disconnected && !res.headersSent) next(error);
            else if (!disconnected) {
                appWinston.error(
                    `Optima import stream failed: ${error instanceof Error ? error.message : String(error)}`,
                );
                send({
                    type: 'error',
                    message:
                        'Nie udało się zakończyć importu lub przygotować raportu. Sprawdź najnowszy raport i audyt przed ponowieniem.',
                });
                res.end();
            }
        } finally {
            clearInterval(heartbeat);
            res.off('close', onClose);
            res.off('error', onClose);
        }
    }

    static async downloadOptimaReport(req: Request, res: Response, next: NextFunction) {
        try {
            const importId = req.params.importId
                ? OptimaReportParamsSchema.parse(req.params).importId
                : undefined;
            const path = await ImportsService.getOptimaReport(importId);
            res.setHeader('Cache-Control', 'no-store');
            res.download(path, (error) => {
                if (error && !res.headersSent) next(error);
            });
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

    static async importBolmaProducts(req: Request, res: Response, next: NextFunction) {
        let disconnected = false;
        const onClose = () => {
            disconnected = true;
        };
        res.on('close', onClose);
        res.setTimeout(0);
        try {
            ProductImportRequestSchema.parse(req.body);
            const path = await ImportsService.importBolmaProducts(req.user!.id, () => disconnected);
            if (!disconnected) {
                res.setHeader('Cache-Control', 'no-store');
                res.download(path, (error) => {
                    if (error && !res.headersSent) next(error);
                });
            }
        } catch (error) {
            if (!disconnected) next(error);
        } finally {
            res.off('close', onClose);
        }
    }

    static async downloadLatestBolmaReport(req: Request, res: Response, next: NextFunction) {
        try {
            const path = await ImportsService.getLatestBolmaReport();
            res.setHeader('Cache-Control', 'no-store');
            res.download(path, (error) => {
                if (error && !res.headersSent) next(error);
            });
        } catch (error) {
            next(error);
        }
    }
}
