import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { translateWithLibreTranslate } from '../../../infrastructure/libretranslate/libreTranslate.adapter';
import { CarGenerationRepository } from '../../carGeneration/repositories/carGenerationRepository';
import { CarModelRepository } from '../../carModel/repositories/carModelRepository';
import type { EmagListingTranslations } from '../../marketplaceIntegrations/offers/adapters/emag/emagOffers.schema';
import { productListingPlaceholders } from '../../productListingTemplate/constants/productListingPlaceholders';
import { mapProductListingContent } from '../../productListingTemplate/mappers/productListingContentMapper';
import type { ProductListingTemplatePreviewResponse } from '../../productListingTemplate/types/productListingTemplate.types';
import { ProductRepository } from '../repositories/productRepository';
import type { PreviewProductListingDTO } from '../types/product.request.types';

export class ProductPreviewService {
    static async previewProductListing(product: PreviewProductListingDTO): Promise<ProductListingTemplatePreviewResponse> {
        const [listingTemplate, department, producer, model, generation] = await Promise.all([
            ProductRepository.findActiveListingTemplate(product.listingTemplateId, product.departmentId),
            ProductRepository.findActiveDepartment(product.departmentId),
            ProductRepository.findActiveProducer(product.producerId),
            CarModelRepository.findById(product.carModelId),
            product.carGenerationId ? CarGenerationRepository.findById(product.carGenerationId) : null,
        ]);
        if (!listingTemplate || !department || !producer) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Sprawdź, czy dział, producent i szablon ogłoszenia są nadal dostępne.');
        }
        if (!model || (product.carGenerationId && generation?.carModel.id !== model.id)) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Sprawdź wybrany model i roczniki pojazdu.');
        }

        const { title, summary, description, listingContentError } = mapProductListingContent({
            ...product,
            listingTemplate,
            department,
            producer,
            productFitments: [{ isPrimary: true, carBrand: model.carBrand, carModel: model, carGeneration: generation }],
        });
        if (title === null || summary === null || description === null) {
            const variable = listingContentError?.match(/{{\s*([^{}]+?)\s*}}/)?.[1];
            const label = productListingPlaceholders.find(({ name }) => name === variable)?.label;
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, label
                ? `Wybrany szablon wymaga pola „${label}”. Uzupełnij dane, zmień dopasowanie lub wybierz inny szablon.`
                : 'Sprawdź pola używane w wybranym szablonie ogłoszenia.');
        }
        return { title, summary, description };
    }

    static async prepareEmagTranslations(product: PreviewProductListingDTO): Promise<EmagListingTranslations> {
        const { title, description } = await this.previewProductListing(product);
        const translate = async (target: 'ro' | 'hu' | 'bg') => {
            const [translatedTitle, translatedDescription] = await Promise.all([
                translateWithLibreTranslate(title, 'pl', target, 'text'),
                translateWithLibreTranslate(description, 'pl', target, 'html'),
            ]);
            return { title: translatedTitle, description: translatedDescription };
        };
        const [RO, HU, BG] = await Promise.all([translate('ro'), translate('hu'), translate('bg')]);
        return { RO, HU, BG };
    }
}
