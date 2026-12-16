import { OperationStatus } from '@prisma/client';
import { AppError, ErrorNames } from '../../errors/errorHandler';
import { createAuditLog } from '../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../shared/constants/actions';
import { ENTITIES } from '../../shared/constants/entities';
import { ProductListingTemplateRepository } from './repositories/productListingTemplateRepository';
import {
    CreateProductListingTemplateDTO,
    UpdateProductListingTemplateDTO,
    PreviewProductListingTemplateDTO,
} from './schemas/productListingTemplate.schema';
import {
    DeleteProductListingTemplateResponse,
    ProductListingTemplateResponse,
    ProductListingPlaceholderResponse,
    ProductListingTemplatePreviewResponse,
} from './types/productListingTemplate.types';
import { productListingExampleValues, productListingPlaceholders } from './constants/productListingPlaceholders';
import { renderProductListingTemplate } from './utils/rendering/renderProductListingTemplate';

export class ProductListingTemplateService {
    static getPlaceholders(): ProductListingPlaceholderResponse[] {
        return productListingPlaceholders;
    }

    static preview(data: PreviewProductListingTemplateDTO): ProductListingTemplatePreviewResponse {
        return {
            title: renderProductListingTemplate(data.titleTemplate, productListingExampleValues),
            summary: renderProductListingTemplate(data.summaryTemplate, productListingExampleValues, true),
            description: renderProductListingTemplate(data.descriptionTemplate, productListingExampleValues, true),
        };
    }

    static async getProductListingTemplates(): Promise<ProductListingTemplateResponse[]> {
        return ProductListingTemplateRepository.findAll();
    }

    static async getProductListingTemplate(
        productListingTemplateId: string,
    ): Promise<ProductListingTemplateResponse> {
        const productListingTemplate = await ProductListingTemplateRepository.findById(
            productListingTemplateId,
        );

        if (!productListingTemplate) {
            throw new AppError(
                ErrorNames.RESOURCE_NOT_FOUND,
                404,
                'Nie znaleziono szablonu oferty.',
            );
        }

        return productListingTemplate;
    }

    static async createProductListingTemplate(
        productListingTemplateData: CreateProductListingTemplateDTO,
    ): Promise<ProductListingTemplateResponse> {
        if (productListingTemplateData.departmentId) {
            await this.ensureDepartmentExists(productListingTemplateData.departmentId);
        }
        await this.ensureProductListingTemplateNameIsAvailable(productListingTemplateData.name);

        const createdProductListingTemplate = await ProductListingTemplateRepository.create(
            productListingTemplateData,
        );

        await createAuditLog({
            entityName: ENTITIES.PRODUCT_LISTING_TEMPLATE,
            entityId: createdProductListingTemplate.id,
            action: ACTIONS.CREATE,
            operationStatus: OperationStatus.SUCCESS,
            dataBefore: null,
            dataAfter: createdProductListingTemplate,
        });

        return createdProductListingTemplate;
    }

    static async updateProductListingTemplate(
        productListingTemplateId: string,
        productListingTemplateData: UpdateProductListingTemplateDTO,
    ): Promise<ProductListingTemplateResponse> {
        const existingProductListingTemplate = await this.getProductListingTemplate(
            productListingTemplateId,
        );

        if (productListingTemplateData.departmentId) {
            await this.ensureDepartmentExists(productListingTemplateData.departmentId);
            if (productListingTemplateData.departmentId !== existingProductListingTemplate.department?.id) {
                const productsInOtherDepartments = await ProductListingTemplateRepository.countAssignedProducts(
                    productListingTemplateId,
                    productListingTemplateData.departmentId,
                );
                if (productsInOtherDepartments > 0) {
                    throw new AppError(
                        ErrorNames.CONFLICT,
                        409,
                        'Nie można ograniczyć szablonu do wybranego działu, ponieważ korzystają z niego produkty spoza tego działu.',
                    );
                }
            }
        }
        await this.ensureProductListingTemplateNameIsAvailable(
            productListingTemplateData.name,
            productListingTemplateId,
        );

        const updatedProductListingTemplate = await ProductListingTemplateRepository.update(
            productListingTemplateId,
            productListingTemplateData,
        );

        await createAuditLog({
            entityName: ENTITIES.PRODUCT_LISTING_TEMPLATE,
            entityId: productListingTemplateId,
            action: ACTIONS.UPDATE,
            operationStatus: OperationStatus.SUCCESS,
            dataBefore: existingProductListingTemplate,
            dataAfter: updatedProductListingTemplate,
        });

        return updatedProductListingTemplate;
    }

    static async deleteProductListingTemplate(
        productListingTemplateId: string,
    ): Promise<DeleteProductListingTemplateResponse> {
        const existingProductListingTemplate = await this.getProductListingTemplate(
            productListingTemplateId,
        );

        const assignedProductsCount = await ProductListingTemplateRepository.countAssignedProducts(
            productListingTemplateId,
        );

        if (assignedProductsCount > 0) {
            throw new AppError(
                ErrorNames.CONFLICT,
                409,
                'Nie można usunąć szablonu oferty przypisanego do produktów.',
            );
        }

        await ProductListingTemplateRepository.softDelete(productListingTemplateId);

        await createAuditLog({
            entityName: ENTITIES.PRODUCT_LISTING_TEMPLATE,
            entityId: productListingTemplateId,
            action: ACTIONS.DELETE,
            operationStatus: OperationStatus.SUCCESS,
            dataBefore: existingProductListingTemplate,
            dataAfter: null,
        });

        return {
            message: 'Product listing template has been deleted successfully',
        };
    }

    private static async ensureDepartmentExists(departmentId: string) {
        const department = await ProductListingTemplateRepository.findActiveDepartment(departmentId);

        if (!department) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono działu.');
        }
    }

    private static async ensureProductListingTemplateNameIsAvailable(
        productListingTemplateName: string,
        excludedProductListingTemplateId?: string,
    ) {
        const existingProductListingTemplate = await ProductListingTemplateRepository.findByName(
            productListingTemplateName,
            excludedProductListingTemplateId,
        );

        if (existingProductListingTemplate) {
            throw new AppError(
                ErrorNames.CONFLICT,
                409,
                'Szablon oferty o tej nazwie już istnieje.',
            );
        }
    }
}
