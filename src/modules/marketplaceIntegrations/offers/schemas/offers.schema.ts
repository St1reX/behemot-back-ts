import { z } from 'zod';
import { UuidSchema } from '../../../../shared/schema/commonSchema';
import { EmagOfferIdSchema } from '../adapters/emag/emagOffers.schema';

export const EmagEndOfLifeParamsSchema = z.object({
    id: UuidSchema,
    externalId: EmagOfferIdSchema.transform(String),
});

export const MarketplaceListingParamsSchema = z.object({
    id: UuidSchema,
    listingId: UuidSchema,
});

export const MarketplaceListingDetailsQuerySchema = z.object({
    translate: z.literal('true').transform(() => true).optional(),
});

export const MarketplaceListingsMergeParamsSchema = z.object({ id: UuidSchema, productId: UuidSchema });

export const MarketplaceListingsMergeSchema = z.object({
    keepListingId: UuidSchema,
    deactivateListingIds: z.array(UuidSchema).min(1),
}).strict().refine(({ keepListingId, deactivateListingIds }) =>
    !deactivateListingIds.includes(keepListingId) && new Set(deactivateListingIds).size === deactivateListingIds.length,
    { path: ['deactivateListingIds'], message: 'Każda oferta może wystąpić tylko raz i musi różnić się od zachowywanej oferty.' },
);

export const MarketplaceListingPublicationSchema = z.object({
    status: z.enum(['ACTIVE', 'ENDED']),
}).strict();

export const MarketplacePublicationQuerySchema = z.object({
    operationId: z.string().trim().min(1).max(255).optional(),
}).strict();

export const PrestashopListingIdSchema = z.string().regex(/^[1-9]\d{0,15}$/);
export const MarketplaceListingImageIdSchema = z.string().regex(/^(?:[1-9]\d{0,15}|[a-f0-9]{64})$/);

export const MarketplaceListingCategoriesQuerySchema = z.object({ languageId: PrestashopListingIdSchema.optional() }).strict();
export const MarketplaceListingImageParamsSchema = MarketplaceListingParamsSchema.extend({ imageId: MarketplaceListingImageIdSchema });

const categoryIdentifier = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export const MarketplaceListingCreationCategoriesQuerySchema = z.object({
    parentId: categoryIdentifier.optional(),
    cursor: z.string().regex(/^[1-9]\d{0,14}$/).transform(Number).optional(),
}).strict();
export const MarketplaceListingCreationCategoryParamsSchema = z.object({ id: UuidSchema, categoryId: categoryIdentifier });
export const MarketplaceListingCreationParametersQuerySchema = z.object({
    includeOptional: z.literal('true').transform(() => true).optional(),
    parameterIds: z.string().regex(/^[1-9]\d*(,[1-9]\d*)*$/).transform((value) => value.split(',')).optional(),
    valuesPage: z.string().regex(/^[1-9]\d{0,8}$/).transform(Number).optional(),
    translate: z.enum(['true', 'names', 'values']).optional(),
});
export const MarketplaceListingCategorySearchQuerySchema = z.object({
    search: z.string().trim().min(2).max(120).optional(),
    parentId: categoryIdentifier.optional(),
    root: z.literal('true').transform(() => true).optional(),
    retry: z.literal('true').transform(() => true).optional(),
}).strict();
export type MarketplaceListingCategorySearchQuery = z.infer<typeof MarketplaceListingCategorySearchQuerySchema>;
