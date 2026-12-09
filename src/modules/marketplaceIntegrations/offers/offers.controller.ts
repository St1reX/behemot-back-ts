import type { NextFunction, Request, Response } from 'express';
import { MarketplaceOffersService } from './offers.service';
import { IdParamsSchema } from '../../../shared/schema/commonSchema';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { errorWinston } from '../../../config/logger/errorWinston';
import { deleteUploadedFiles, toUploadedFile } from '../../../config/multer';
import { createNdjsonStream } from '../../../shared/utils/ndjsonStream';
import type { MarketplaceListingsSyncEvent } from './types/offers.types';
import { MarketplaceListingCategoriesQuerySchema, MarketplaceListingImageParamsSchema, MarketplaceListingParamsSchema, MarketplaceListingPublicationSchema, MarketplaceListingUpdateSchema, MarketplacePublicationQuerySchema } from './schemas/offers.schema';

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

    static async getListingEditOptions(req: Request, res: Response, next: NextFunction) {
        try {
            const { id, listingId } = MarketplaceListingParamsSchema.parse(req.params);
            const options = await MarketplaceOffersService.getListingEditOptions(id, listingId);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(options);
        } catch (error) {
            next(error);
        }
    }

    static async getListingEditCategories(req: Request, res: Response, next: NextFunction) {
        try {
            const { id, listingId } = MarketplaceListingParamsSchema.parse(req.params);
            const { languageId } = MarketplaceListingCategoriesQuerySchema.parse(req.query);
            const categories = await MarketplaceOffersService.getListingEditCategories(id, listingId, languageId);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(categories);
        } catch (error) {
            next(error);
        }
    }

    static async getListingEditFeatures(req: Request, res: Response, next: NextFunction) {
        try {
            const { id, listingId } = MarketplaceListingParamsSchema.parse(req.params);
            const features = await MarketplaceOffersService.getListingEditFeatures(id, listingId);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(features);
        } catch (error) {
            next(error);
        }
    }

    static async updateListing(req: Request, res: Response, next: NextFunction) {
        try {
            const { id, listingId } = MarketplaceListingParamsSchema.parse(req.params);
            const input = MarketplaceListingUpdateSchema.parse(req.body);
            const details = await MarketplaceOffersService.updateListing(id, listingId, req.user!.id, input);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(details);
        } catch (error) {
            next(error);
        }
    }

    static async addListingImage(req: Request, res: Response, next: NextFunction) {
        const file = req.file ? toUploadedFile(req.file) : null;
        try {
            const { id, listingId } = MarketplaceListingParamsSchema.parse(req.params);
            if (!file) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybierz zdjęcie do przesłania.');
            const images = await MarketplaceOffersService.updateListingImage(id, listingId, req.user!.id, { file });
            res.setHeader('Cache-Control', 'no-store');
            res.status(201).json(images);
        } catch (error) {
            next(error);
        } finally {
            if (file) await deleteUploadedFiles([file]).catch((error) => errorWinston.error('Nie udało się usunąć tymczasowego zdjęcia oferty.', error));
        }
    }

    static async deleteListingImage(req: Request, res: Response, next: NextFunction) {
        try {
            const { id, listingId, imageId } = MarketplaceListingImageParamsSchema.parse(req.params);
            await MarketplaceOffersService.updateListingImage(id, listingId, req.user!.id, { imageId });
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json({ message: 'Usunięto zdjęcie oferty.' });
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
