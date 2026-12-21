import type { ProductListingTemplateRepository } from '../repositories/productListingTemplateRepository';
import type { ProductListingTemplateResponse } from '../types/productListingTemplate.types';

type Template = Awaited<ReturnType<typeof ProductListingTemplateRepository.findAll>>[number];

export function mapProductListingTemplate({ products, ...template }: Template): ProductListingTemplateResponse {
    return { ...template, isAssigned: products.length > 0 };
}
