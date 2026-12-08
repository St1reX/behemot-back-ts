import type { NextFunction, Request, Response } from 'express';
import { MarketplaceOffersService } from './offers.service';
import { IdParamsSchema } from '../../../shared/schema/commonSchema';
import { AppError } from '../../../errors/errorHandler';
import { createNdjsonStream } from '../../../shared/utils/ndjsonStream';
import type { MarketplaceListingsSyncEvent } from './types/offers.types';
import { MarketplaceListingParamsSchema, MarketplaceListingPublicationSchema, MarketplacePublicationQuerySchema } from './schemas/offers.schema';

export class MarketplaceOffersController {
    static async getListingPublication(req: Request, res: Response, next: NextFunction) {
        try {
            const { id, listingId } = MarketplaceListingParamsSchema.parse(req.params);
            const { operationId } = MarketplacePublicationQuerySchema.parse(req.query);
            const result = await MarketplaceOffersService.updateListingPublication(id, listingId, req.user!.id, undefined, operationId);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(result);
        } catch (error) {
            next(error);
        }
    }

    static async setListingPublication(req: Request, res: Response, next: NextFunction) {
        try {
            const { id, listingId } = MarketplaceListingParamsSchema.parse(req.params);
            const { status } = MarketplaceListingPublicationSchema.parse(req.body);
            const result = await MarketplaceOffersService.updateListingPublication(id, listingId, req.user!.id, status);
            res.setHeader('Cache-Control', 'no-store');
            res.status(result.operationId ? 202 : 200).json(result);
        } catch (error) {
            next(error);
        }
    }

    static async getListingDetails(req: Request, res: Response, next: NextFunction) {
        try {
            const { id, listingId } = MarketplaceListingParamsSchema.parse(req.params);
            const details = await MarketplaceOffersService.getListingDetails(id, listingId);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(details);
        } catch (error) {
            next(error);
        }
    }

    static async synchronizeListings(req: Request, res: Response, next: NextFunction) {
        const stream = createNdjsonStream<MarketplaceListingsSyncEvent>(res, { type: 'heartbeat' });
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const result = await MarketplaceOffersService.synchronizeListings(id, req.user!.id, stream.isDisconnected,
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
}
