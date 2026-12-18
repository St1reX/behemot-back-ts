import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../../../errors/errorHandler';
import { IdParamsSchema } from '../../../shared/schema/commonSchema';
import { createNdjsonStream } from '../../../shared/utils/ndjsonStream';
import { MarketplaceOfferSyncService } from './services/offerSync.service';
import type { MarketplaceListingsSyncEvent } from './types/offerSync.response.types';

export class MarketplaceOfferSyncController {
    static async synchronizeListings(req: Request, res: Response, next: NextFunction) {
        const stream = createNdjsonStream<MarketplaceListingsSyncEvent>(res, { type: 'heartbeat' });
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const result = await MarketplaceOfferSyncService.synchronizeListings(id, req.user!.id, stream.isDisconnected,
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
