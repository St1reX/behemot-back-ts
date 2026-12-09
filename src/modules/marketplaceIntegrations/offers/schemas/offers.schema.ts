import { z } from 'zod';
import { UuidSchema } from '../../../../shared/schema/commonSchema';

export const MarketplaceListingParamsSchema = z.object({
    id: UuidSchema,
    listingId: UuidSchema,
});

export const MarketplaceListingPublicationSchema = z.object({
    status: z.enum(['ACTIVE', 'ENDED']),
}).strict();

export const MarketplacePublicationQuerySchema = z.object({
    operationId: z.string().trim().min(1).max(255).optional(),
}).strict();

const externalIdentifier = z.string().regex(/^[1-9]\d{0,15}$/);
export const MarketplaceListingCategoriesQuerySchema = z.object({ languageId: externalIdentifier.optional() }).strict();
export const MarketplaceListingImageParamsSchema = MarketplaceListingParamsSchema.extend({ imageId: externalIdentifier });
export const MarketplaceListingUpdateSchema = z.object({
    title: z.string().trim().min(1).max(128).optional(),
    reference: z.string().trim().max(64).optional(),
    ean: z.string().trim().regex(/^\d{0,13}$/).optional(),
    summary: z.string().max(100_000).optional(),
    description: z.string().max(1_000_000).optional(),
    grossPrice: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/).optional(),
    quantity: z.number().int().min(-2_147_483_648).max(2_147_483_647).optional(),
    coverImageId: externalIdentifier.optional(),
    categoryId: externalIdentifier.optional(),
    featureValues: z.record(externalIdentifier, z.array(externalIdentifier).max(1, 'Wybierz tylko jedną wartość dla każdej cechy.')).optional(),
}).strict().refine(
    ({ featureValues, ...fields }) => Object.keys(fields).length > 0 || Object.keys(featureValues ?? {}).length > 0,
    'Wprowadź przynajmniej jedną zmianę w ofercie.',
);

export type MarketplaceListingUpdate = z.infer<typeof MarketplaceListingUpdateSchema>;
