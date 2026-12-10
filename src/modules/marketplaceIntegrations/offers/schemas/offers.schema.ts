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
const imageIdentifier = z.string().regex(/^(?:[1-9]\d{0,15}|[a-f0-9]{64})$/);
const parameterValue = z.string().min(1).max(2000);
const allegroParameterValueSchema = z.object({
    values: z.array(parameterValue).max(100).optional(),
    valuesIds: z.array(parameterValue).max(100).optional(),
    rangeValue: z.object({ from: parameterValue, to: parameterValue }).strict().optional(),
}).strict();
export const allegroDescriptionItemSchema = z.discriminatedUnion('type', [
    z.object({ type: z.literal('TEXT'), content: z.string().min(1).max(40_000) }).strict(),
    z.object({ type: z.literal('IMAGE'), url: z.string().url().max(2048) }).strict(),
]);
const allegroListingChanges = z.object({
    categoryId: z.string().regex(/^[a-zA-Z0-9-]{1,64}$/).optional(),
    parametersCategoryId: z.string().max(64).optional(),
    description: z.array(z.object({ items: z.array(allegroDescriptionItemSchema).min(1).max(2) }).strict()).max(100).optional(),
    parameters: z.array(z.object({
        id: externalIdentifier,
        productIndex: z.number().int().nonnegative().optional(),
        productId: UuidSchema.optional(),
        value: allegroParameterValueSchema.nullable(),
    }).strict()).min(1).max(500).optional(),
}).strict().refine(({ categoryId, description, parameters, parametersCategoryId }) =>
    Boolean(categoryId || description || (parameters && parametersCategoryId)),
);

export const MarketplaceListingCategoriesQuerySchema = z.object({ languageId: externalIdentifier.optional() }).strict();
export const MarketplaceListingImageParamsSchema = MarketplaceListingParamsSchema.extend({ imageId: imageIdentifier });
export const MarketplaceListingUpdateSchema = z.object({
    title: z.string().trim().min(1).max(128).optional(),
    reference: z.string().trim().max(100).optional(),
    ean: z.string().trim().regex(/^\d{0,13}$/).optional(),
    summary: z.string().max(100_000).optional(),
    description: z.string().max(1_000_000).optional(),
    grossPrice: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/).optional(),
    quantity: z.number().int().min(-2_147_483_648).max(2_147_483_647).optional(),
    coverImageId: imageIdentifier.optional(),
    categoryId: externalIdentifier.optional(),
    featureValues: z.record(externalIdentifier, z.array(externalIdentifier).max(1, 'Wybierz tylko jedną wartość dla każdej cechy.')).optional(),
    allegro: allegroListingChanges.optional(),
}).strict().refine(
    ({ featureValues, ...fields }) => Object.keys(fields).length > 0 || Object.keys(featureValues ?? {}).length > 0,
    'Wprowadź przynajmniej jedną zmianę w ofercie.',
);

export type MarketplaceListingUpdate = z.infer<typeof MarketplaceListingUpdateSchema>;
export type AllegroParameterValue = z.infer<typeof allegroParameterValueSchema>;
