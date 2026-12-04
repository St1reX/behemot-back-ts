import { NextFunction, Request, Response } from 'express';
import { MarketplaceIntegrationService } from './marketplaceIntegration.service';
import { MarketplaceChannelParamsSchema } from './schemas/marketplaceIntegration.schema';
import { IdParamsSchema } from '../../shared/schema/commonSchema';
import { AppError, ErrorNames } from '../../errors/errorHandler';
import { createNdjsonStream } from '../../shared/utils/ndjsonStream';
import type { MarketplaceListingsSyncEvent } from './types/marketplaceAdapter.types';

export class MarketplaceIntegrationController {
    static async synchronizeListings(req: Request, res: Response, next: NextFunction) {
        const stream = createNdjsonStream<MarketplaceListingsSyncEvent>(res, { type: 'heartbeat' });
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const result = await MarketplaceIntegrationService.synchronizeListings(id, req.user!.id, stream.isDisconnected,
                (progress) => stream.send({ type: 'progress', ...progress }, true));
            stream.send({ type: 'complete', ...result });
            stream.end();
        } catch (error) {
            if (!stream.isDisconnected()) {
                if (!res.headersSent) next(error);
                else {
                    stream.send({ type: 'error', message: error instanceof AppError ? error.message : 'Nie udało się zakończyć synchronizacji. Zapisane powiązania pozostają w bazie.' });
                    stream.end();
                }
            }
        } finally {
            stream.dispose();
        }
    }

    static async checkMarketplaceConnection(
        req: Request,
        res: Response<Awaited<ReturnType<typeof MarketplaceIntegrationService.checkConnection>>>,
        next: NextFunction,
    ) {
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const result = await MarketplaceIntegrationService.checkConnection(id);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(result);
        } catch (error) {
            next(error);
        }
    }

    static async deleteMarketplaceIntegration(
        req: Request,
        res: Response<Awaited<ReturnType<typeof MarketplaceIntegrationService.deleteIntegration>>>,
        next: NextFunction,
    ) {
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const result = await MarketplaceIntegrationService.deleteIntegration(id);
            res.status(200).json(result);
        } catch (error) {
            next(error);
        }
    }

    static async createMarketplaceIntegration(
        req: Request,
        res: Response<Awaited<ReturnType<typeof MarketplaceIntegrationService.createIntegration>>>,
        next: NextFunction,
    ) {
        try {
            const { channel } = MarketplaceChannelParamsSchema.parse(req.params);
            if (channel === 'ALLEGRO') {
                throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Połącz konto przez autoryzację Allegro.');
            }
            res.setHeader('Cache-Control', 'no-store');
            const integration = await MarketplaceIntegrationService.createIntegration(channel, req.body);
            res.status(201).json(integration);
        } catch (error) {
            next(error);
        }
    }

    static async getIntegrations(
        req: Request,
        res: Response<Awaited<ReturnType<typeof MarketplaceIntegrationService.getIntegrations>>>,
        next: NextFunction,
    ) {
        try {
            const result = await MarketplaceIntegrationService.getIntegrations();
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(result);
        } catch (error) {
            next(error);
        }
    }
}
