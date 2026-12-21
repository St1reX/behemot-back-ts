import type { z } from 'zod';
import type {
    CreateProductRequestSchema,
    CreateProductSchema,
    ImportProductSchema,
    PreviewProductListingSchema,
    RetryProductListingSchema,
    RetryProductListingUpdateSchema,
    UpdateProductDetailsSchema,
    UpdateProductRequestSchema,
    UpdateProductSchema,
} from '../schemas/product.schema';

export type CreateProductDTO = z.infer<typeof CreateProductSchema>;
export type PreviewProductListingDTO = z.infer<typeof PreviewProductListingSchema>;
export type UpdateProductDTO = z.infer<typeof UpdateProductSchema>;
export type RetryProductListingDTO = z.infer<typeof RetryProductListingSchema>;
export type RetryProductListingUpdateDTO = z.infer<typeof RetryProductListingUpdateSchema>;
export type UpdateProductDetailsDTO = z.infer<typeof UpdateProductDetailsSchema>;
export type ImportProductDTO = z.infer<typeof ImportProductSchema>;

export type ProductListingCreationDTO = NonNullable<z.infer<typeof CreateProductRequestSchema>['listingCreation']>;
export type ProductListingEdit = Pick<z.infer<typeof UpdateProductRequestSchema>, 'listingChanges' | 'listingCreation' | 'bolmaPublication'>;
export type ProductListingChanges = NonNullable<ProductListingEdit['listingChanges']>;
