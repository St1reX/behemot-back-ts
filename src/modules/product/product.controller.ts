import { NextFunction, Request, Response } from 'express';
import { ProductService } from './services/product.service';
import { ProductUpdateService } from './services/productUpdate.service';
import { ProductDeletionService } from './services/productDeletion.service';
import { ProductPreviewService } from './services/productPreview.service';
import { IdParamsSchema } from '../../shared/schema/commonSchema';
import { BolmaService } from '../bolma/bolma.service';
import { BolmaCategoryQuerySchema } from '../bolma/schemas/bolma.schema';
import type { BolmaCategoryOptions } from '../bolma/types/bolma.response.types';
import type { EmagListingTranslations } from '../marketplaceIntegrations/offers/adapters/emag/emagOffers.schema';
import {
    CreateProductRequestSchema,
    PreviewProductListingSchema,
    ProductListingParamsSchema,
    RetryProductListingSchema,
    RetryProductListingUpdateSchema,
    UpdateProductDetailsSchema,
    UpdateProductRequestSchema,
} from './schemas/product.schema';
import type { DeleteProductResponse, ProductResponse } from './types/product.response.types';
import type { ProductListingTemplatePreviewResponse } from '../productListingTemplate/types/productListingTemplate.types';
import { cleanupFailedImageUpload, parseProductUploads } from './uploads/product.upload';
import { ACTIONS } from '../../shared/constants/actions';
import { ENTITIES } from '../../shared/constants/entities';

export class ProductController {
    static async getProducts(req: Request, res: Response<ProductResponse[]>, next: NextFunction) {
        try {
            const result = await ProductService.getProducts();

            res.status(200).json(result);
        } catch (error) {
            next(error);
            return;
        }
    }

    static async getProduct(req: Request, res: Response<ProductResponse>, next: NextFunction) {
        try {
            const { id: productId } = IdParamsSchema.parse(req.params);

            const result = await ProductService.getProduct(productId);

            res.status(200).json(result);
        } catch (error) {
            next(error);
            return;
        }
    }

    static async getListingErrors(req: Request, res: Response, next: NextFunction) {
        try {
            const { id } = IdParamsSchema.parse(req.params);
            res.json(await ProductService.getListingErrors(id));
        } catch (error) {
            next(error);
        }
    }

    static async getListingDraftSettings(req: Request, res: Response, next: NextFunction) {
        try {
            const { id, listingId } = ProductListingParamsSchema.parse(req.params);
            res.json(await ProductService.getListingDraftSettings(id, listingId));
        } catch (error) {
            next(error);
        }
    }

    static async retryBolmaUpdate(req: Request, res: Response<ProductResponse>, next: NextFunction) {
        try {
            const { id } = IdParamsSchema.parse(req.params);
            res.json(await ProductUpdateService.retryBolmaUpdate(id, req.user!.id));
        } catch (error) {
            next(error);
        }
    }

    static async retryListingDraft(req: Request, res: Response<ProductResponse>, next: NextFunction) {
        try {
            const { id, listingId } = ProductListingParamsSchema.parse(req.params);
            const input = RetryProductListingSchema.parse(req.body);
            res.json(await ProductUpdateService.retryListingDraft(id, listingId, input, req.user?.id));
        } catch (error) {
            next(error);
        }
    }

    static async previewProductListing(req: Request, res: Response<ProductListingTemplatePreviewResponse>, next: NextFunction) {
        try {
            const data = PreviewProductListingSchema.parse(req.body);
            const result = await ProductPreviewService.previewProductListing(data);
            res.status(200).json(result);
        } catch (error) {
            next(error);
        }
    }

    static async prepareEmagTranslations(req: Request, res: Response<EmagListingTranslations>, next: NextFunction) {
        try {
            const data = PreviewProductListingSchema.parse(req.body);
            const translations = await ProductPreviewService.prepareEmagTranslations(data);
            res.status(200).json(translations);
        } catch (error) {
            next(error);
        }
    }

    static async getBolmaCategories(req: Request, res: Response<BolmaCategoryOptions>, next: NextFunction) {
        try {
            const { carModelId, carGenerationId } = BolmaCategoryQuerySchema.parse(req.query);
            res.json(await BolmaService.getCategoryOptions(carModelId, carGenerationId));
        } catch (error) {
            next(error);
        }
    }

    static async createProduct(req: Request, res: Response<ProductResponse>, next: NextFunction) {
        const uploadedFiles = parseProductUploads(req);

        try {
            const { listingCreation, bolmaPublication, ...validatedData } = CreateProductRequestSchema.parse(req.body);

            const user = req.user;
            const canCreateDrafts = user?.role.privileges.some(({ name }) => name === `${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`) ?? false;
            const result = await ProductService.createProduct(validatedData, uploadedFiles, listingCreation, { userId: user?.id, canCreateDrafts }, bolmaPublication);

            res.status(201).json(result);
        } catch (error) {
            await cleanupFailedImageUpload(uploadedFiles);
            next(error);
            return;
        }
    }

    static async retryListingUpdate(req: Request, res: Response<ProductResponse>, next: NextFunction) {
        try {
            const { id, listingId } = ProductListingParamsSchema.parse(req.params);
            const input = RetryProductListingUpdateSchema.parse(req.body ?? {});
            res.status(200).json(await ProductUpdateService.retryListingUpdate(id, listingId, req.user!.id, input));
        } catch (error) {
            next(error);
        }
    }

    static async updateProduct(req: Request, res: Response<ProductResponse>, next: NextFunction) {
        const uploadedFiles = parseProductUploads(req);

        try {
            const { id: productId } = IdParamsSchema.parse(req.params);
            const { listingChanges, listingCreation, bolmaPublication, ...validatedData } = UpdateProductRequestSchema.parse(req.body);
            const canEditOffers = req.user!.role.privileges.some(({ name }) => name === `${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`);
            const result = await ProductUpdateService.updateProduct(productId, validatedData, uploadedFiles, {
                listingChanges, listingCreation, bolmaPublication, userId: canEditOffers ? req.user!.id : undefined,
            });

            res.status(200).json(result);
        } catch (error) {
            await cleanupFailedImageUpload(uploadedFiles);
            next(error);
            return;
        }
    }

    static async updateProductDetails(req: Request, res: Response<ProductResponse>, next: NextFunction) {
        try {
            const { id: productId } = IdParamsSchema.parse(req.params);
            const validatedData = UpdateProductDetailsSchema.parse(req.body);
            const canEditOffers = req.user!.role.privileges.some(({ name }) => name === `${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`);
            const result = await ProductUpdateService.updateProductDetails(productId, validatedData, canEditOffers ? req.user!.id : undefined);
            res.status(200).json(result);
        } catch (error) {
            next(error);
        }
    }

    static async deleteProduct(
        req: Request,
        res: Response<DeleteProductResponse>,
        next: NextFunction,
    ) {
        try {
            const { id: productId } = IdParamsSchema.parse(req.params);

            const canDeleteExternalListings = req.user?.role.privileges.some(({ name }) => name === `${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`) ?? false;
            const result = await ProductDeletionService.deleteProduct(productId, canDeleteExternalListings);

            res.status(200).json(result);
        } catch (error) {
            next(error);
            return;
        }
    }
}
