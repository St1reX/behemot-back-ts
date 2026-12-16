import type { NextFunction, Request, Response } from 'express';
import { setTimeout as delay } from 'node:timers/promises';
import { createNdjsonStream } from '../../../shared/utils/ndjsonStream';
import { MarketplaceOffersService } from './offers.service';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { errorWinston } from '../../../config/logger/errorWinston';
import { deleteUploadedFiles, toUploadedFile } from '../../../config/multer';
import { IdParamsSchema } from '../../../shared/schema/commonSchema';
import {
    MarketplaceListingCategoriesQuerySchema, MarketplaceListingCategorySearchQuerySchema, MarketplaceListingCreationCategoriesQuerySchema, MarketplaceListingCreationCategoryParamsSchema,
    MarketplaceListingImageParamsSchema, MarketplaceListingParamsSchema, MarketplaceListingPublicationSchema,
    MarketplaceListingsMergeParamsSchema, MarketplaceListingsMergeSchema, MarketplacePublicationQuerySchema,
} from './schemas/offers.schema';
import { MarketplaceListingUpdateSchema } from './schemas/offersUpdate.schema';
import type { MarketplaceListingCategorySearch, MarketplaceListingCategorySearchEvent } from './types/offers.response.types';

export class MarketplaceOffersController {
    static async getListingCreationCategories(req: Request, res: Response, next: NextFunction) {
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const query = MarketplaceListingCreationCategoriesQuerySchema.parse(req.query);
            const result = await MarketplaceOffersService.getListingCreationCategories(id, query);
            res.status(200).json(result);
        } catch (error) {
            next(error);
        }
    }

    static async searchListingCreationCategories(req: Request, res: Response, next: NextFunction) {
        let stream: ReturnType<typeof createNdjsonStream<MarketplaceListingCategorySearchEvent>> | undefined;
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const query = MarketplaceListingCategorySearchQuerySchema.parse(req.query);
            const readSearch = await MarketplaceOffersService.openListingCreationCategorySearch(id, query);
            if (res.destroyed) return;
            res.vary('Accept');
            if (req.accepts(['json', 'application/x-ndjson']) !== 'application/x-ndjson') {
                res.status(200).json(readSearch());
                return;
            }

            stream = createNdjsonStream<MarketplaceListingCategorySearchEvent>(res, { type: 'heartbeat' });
            let previous: MarketplaceListingCategorySearch | undefined;
            while (!stream.isDisconnected()) {
                if (!res.writableNeedDrain) {
                    const snapshot = readSearch();
                    if (snapshot !== previous) {
                        const { categories, indexing, error } = snapshot;
                        const before = previous;
                        const unchanged = before?.indexing === indexing && before.error === error
                            && before.categories.length === categories.length && categories.every((row, index) => {
                                const old = before.categories[index];
                                return row.id === old.id && row.path === old.path && row.name === old.name && row.leaf === old.leaf;
                            });
                        previous = snapshot;
                        if (!unchanged) {
                            for (const category of categories) stream.send({ type: 'category', category });
                            stream.send({ type: 'snapshot', indexing, error });
                        }
                        if (!indexing) {
                            stream.end();
                            return;
                        }
                    }
                }
                await delay(400, undefined, { ref: false });
            }
        } catch (error) {
            if (!res.headersSent) next(error);
            else if (!stream?.isDisconnected()) res.destroy();
        } finally {
            stream?.dispose();
        }
    }

    static async getListingCreationParameters(req: Request, res: Response, next: NextFunction) {
        try {
            const { id, categoryId } = MarketplaceListingCreationCategoryParamsSchema.parse(req.params);
            const result = await MarketplaceOffersService.getListingCreationParameters(id, categoryId);
            res.status(200).json(result);
        } catch (error) {
            next(error);
        }
    }

    static async getListingShippingRates(req: Request, res: Response, next: NextFunction) {
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const result = await MarketplaceOffersService.getListingShippingRates(id);
            res.status(200).json(result);
        } catch (error) {
            next(error);
        }
    }

    static async mergeListings(req: Request, res: Response, next: NextFunction) {
        try {
            const { id, productId } = MarketplaceListingsMergeParamsSchema.parse(req.params);
            const input = MarketplaceListingsMergeSchema.parse(req.body);
            const result = await MarketplaceOffersService.mergeListings(id, productId, req.user!.id, input);
            res.setHeader('Cache-Control', 'no-store');
            res.status(result.outcomes.some(({ status }) => status === 'accepted') ? 202 : 200).json(result);
        } catch (error) {
            next(error);
        }
    }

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

    static async getListingPreview(req: Request, res: Response, next: NextFunction) {
        try {
            const { id, listingId } = MarketplaceListingParamsSchema.parse(req.params);
            const preview = await MarketplaceOffersService.getListingPreview(id, listingId);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(preview);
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
}
