import type { UploadedFile } from '../../../types/upload.types';
import { OperationStatus } from '@prisma/client';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { appWinston } from '../../../config/logger/appWinston';
import { createAuditLog } from '../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import type { BolmaProductListing } from '../../bolma/types/bolma.product.types';
import type { BolmaPublicationDTO } from '../../bolma/schemas/bolma.schema';
import { mapProductResponse } from '../mappers/productMapper';
import { ProductRepository } from '../repositories/productRepository';
import type { CreateProductDTO, ProductListingCreationDTO, UpdateProductDetailsDTO } from '../types/product.request.types';
import type { ProductResponse } from '../types/product.response.types';
import { storeProductImages } from '../uploads/product.upload';
import { ProductBolmaService } from './productBolma.service';
import { ProductListingService } from './productListing.service';

export class ProductService {
    static async getProducts(): Promise<ProductResponse[]> {
        const products = await ProductRepository.findAll();

        return products.map(mapProductResponse);
    }

    static async getProductRecord(productId: string) {
        const product = await ProductRepository.findById(productId);
        if (!product) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono produktu.');
        return product;
    }

    static async getProduct(productId: string): Promise<ProductResponse> {
        return mapProductResponse(await this.getProductRecord(productId));
    }

    static async getListingErrors(productId: string) {
        const product = await this.getProduct(productId);
        return ProductListingService.translateListingErrors(product.externalListings);
    }

    static async getListingDraftSettings(productId: string, listingId: string) {
        const product = await this.getProductRecord(productId);
        return ProductListingService.getListingDraftSettings(product, listingId);
    }

    static async createProduct(
        productData: CreateProductDTO, files: UploadedFile[] = [], listingCreation?: ProductListingCreationDTO,
        actor?: { userId?: string; canCreateDrafts: boolean },
        bolmaPublication?: BolmaPublicationDTO,
    ): Promise<ProductResponse> {
        if (listingCreation && !actor?.canCreateDrafts) {
            throw new AppError(ErrorNames.FORBIDDEN, 403, 'Nie masz uprawnień do tworzenia ofert w integracjach.');
        }
        if (bolmaPublication && !actor?.canCreateDrafts) {
            throw new AppError(ErrorNames.FORBIDDEN, 403, 'Nie masz uprawnień do dodawania produktów do Bolmy.');
        }
        const fitments = productData.productFitments ?? [];
        ProductBolmaService.validateFitments(fitments, bolmaPublication);
        if (listingCreation && (!fitments.length || productData.quantity === undefined || productData.price <= 0)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Do utworzenia szkiców podaj dopasowanie, stan magazynowy i dodatnią cenę.');
        }
        const draftIntegrations = listingCreation ? await ProductListingService.prepareDraftIntegrations(fitments, listingCreation) : [];
        await this.ensureProductRelationsExist(productData);
        await this.ensureSkuAvailable(productData.sku);

        const uploaded = await storeProductImages(files, productData.sku);
        const data = {
            ...productData,
            includePhotosInDescription: productData.includePhotosInDescription ?? listingCreation?.includePhotosInDescription,
            imagesUrls: [...productData.imagesUrls, ...uploaded.imagesUrls],
            descriptionImagesUrls: [...productData.descriptionImagesUrls, ...uploaded.descriptionImagesUrls],
        };
        const save = (listings?: BolmaProductListing[]) => ProductRepository.create(data, draftIntegrations, listings);
        const result = bolmaPublication ? await ProductBolmaService.withPublication(data, bolmaPublication, [], save) : await save();
        const { product: createdProduct, drafts } = result;
        let createdProductResponse = mapProductResponse(createdProduct);
        if (drafts.length) {
            try {
                const queued = await ProductListingService.enqueueNewDrafts(result, actor?.userId, listingCreation?.emagTranslations);
                if (!queued) createdProductResponse = await this.getProduct(createdProduct.id);
            } catch (statusError) {
                appWinston.error(`Nie udało się odczytać statusów szkiców produktu ${createdProduct.id}.`, statusError);
            }
        }

        await createAuditLog({
            entityName: ENTITIES.PRODUCT,
            entityId: createdProduct.id,
            action: ACTIONS.CREATE,
            operationStatus: OperationStatus.SUCCESS,
            dataBefore: null,
            dataAfter: createdProductResponse,
        });

        return createdProductResponse;
    }

    static async ensureProductRelationsExist(
        { warehouseId, listingTemplateId, departmentId, producerId }:
            Pick<UpdateProductDetailsDTO, 'warehouseId' | 'departmentId' | 'producerId'> & { listingTemplateId?: string },
    ) {
        const [warehouse, listingTemplate, department, producer] = await Promise.all([
            warehouseId && ProductRepository.findActiveWarehouse(warehouseId),
            listingTemplateId && ProductRepository.findActiveListingTemplate(listingTemplateId, departmentId ?? null),
            departmentId && ProductRepository.findActiveDepartment(departmentId),
            producerId && ProductRepository.findActiveProducer(producerId),
        ]);

        if (warehouseId && !warehouse) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono magazynu.');
        }

        if (departmentId && !department) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono działu.');
        }

        if (listingTemplateId && !listingTemplate) {
            throw new AppError(
                ErrorNames.RESOURCE_NOT_FOUND,
                404,
                'Nie znaleziono szablonu oferty dla wybranego działu.',
            );
        }

        if (producerId && !producer) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono producenta.');
        }
    }

    static async ensureSkuAvailable(sku: string, excludedProductId?: string) {
        const existingProduct = await ProductRepository.findConflictingProduct(sku, excludedProductId);
        if (existingProduct) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Numer SKU produktu jest już zajęty.');
        }
    }
}
