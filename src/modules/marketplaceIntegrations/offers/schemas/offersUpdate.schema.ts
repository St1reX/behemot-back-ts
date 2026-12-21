import { z } from 'zod';
import { weightSchema } from '../../../../shared/schema/productMeasurements.schema';
import { UuidSchema } from '../../../../shared/schema/commonSchema';
import { MarketplaceListingImageIdSchema, PrestashopListingIdSchema } from './offers.schema';

const parameterValue = z.string().min(1).max(2000);
export const AllegroParameterValueSchema = z.object({
    values: z.array(parameterValue).max(100).optional(),
    valuesIds: z.array(parameterValue).max(100).optional(),
    rangeValue: z.object({ from: parameterValue, to: parameterValue }).strict().optional(),
}).strict();
export const MarketplaceListingDraftSettingsSchema = z.object({
    integrationId: UuidSchema,
    categoryId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
    shippingRateId: z.string().trim().min(1).max(100).optional(),
    parameters: z.array(z.object({
        id: z.string().regex(/^[1-9]\d{0,15}$/),
        value: AllegroParameterValueSchema,
    }).strict()).max(500).refine((parameters) => new Set(parameters.map(({ id }) => id)).size === parameters.length),
}).strict();
const descriptionItemSchema = z.discriminatedUnion('type', [
    z.object({ type: z.literal('TEXT'), content: z.string().min(1).max(40_000) }).strict(),
    z.object({ type: z.literal('IMAGE'), url: z.string().url().max(2048) }).strict(),
]);
const listingDescriptionSchema = z.array(z.object({ items: z.array(descriptionItemSchema).min(1).max(2) }).strict()).max(100);
export const AllegroListingChangesSchema = z.object({
    categoryId: z.string().regex(/^[a-zA-Z0-9-]{1,64}$/).optional(),
    parametersCategoryId: z.string().max(64).optional(),
    description: listingDescriptionSchema.optional(),
    parameters: z.array(z.object({
        id: z.string().regex(/^[1-9]\d{0,15}$/),
        productIndex: z.number().int().nonnegative().optional(),
        productId: UuidSchema.optional(),
        value: AllegroParameterValueSchema.nullable(),
    }).strict()).min(1).max(500).optional(),
}).strict().refine(({ categoryId, description, parameters, parametersCategoryId }) =>
    Boolean(categoryId || description || (parameters && parametersCategoryId)),
);

const commonFields = {
    title: z.string().trim().min(1).max(128).optional(),
    reference: z.string().trim().max(100).optional(),
    grossPrice: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/).optional(),
    quantity: z.number().int().min(-2_147_483_648).max(2_147_483_647).optional(),
    coverImageId: MarketplaceListingImageIdSchema.optional(),
};

const prestashopFields = {
    ean: z.string().trim().regex(/^\d{0,13}$/).optional(),
    summary: z.string().max(100_000).optional(),
    description: z.string().max(1_000_000).optional(),
    categoryId: PrestashopListingIdSchema.optional(),
    featureValues: z.record(PrestashopListingIdSchema, z.array(PrestashopListingIdSchema).max(1, 'Wybierz tylko jedną wartość dla każdej cechy.')).optional(),
};

const erliChangesSchema = z.object({
    description: z.union([listingDescriptionSchema, z.string().max(100_000)]).optional(),
    gallery: z.object({
        version: z.string().regex(/^[a-f0-9]{64}$/),
        urls: z.array(z.string().trim().url().max(2048).refine((value) => /^https?:\/\//i.test(value))).max(100),
    }).strict().optional(),
    parameters: z.object({
        categoryId: z.string().regex(/^[1-9]\d{0,15}$/),
        version: z.string().regex(/^[a-f0-9]{64}$/),
        changes: z.array(z.object({
            id: z.string().regex(/^[1-9]\d{0,15}$/),
            value: z.union([
                z.object({ values: z.array(parameterValue).min(1).max(200) }).strict(),
                z.object({ valuesIds: z.array(parameterValue).min(1).max(200) }).strict(),
                z.object({ rangeValue: z.object({ from: parameterValue, to: parameterValue }).strict() }).strict(),
            ]).nullable(),
        }).strict()).min(1).max(500),
    }).strict().optional(),
}).strict().refine(({ description, gallery, parameters }) => description !== undefined || gallery !== undefined || parameters !== undefined);

const emagChangesSchema = z.object({
    version: z.string().regex(/^[a-f0-9]{64}$/),
    contentInPolish: z.boolean().optional(),
    title: z.string().trim().min(1).max(255).optional(),
    description: z.string().trim().min(1).max(1_000_000).optional(),
    gallery: z.array(z.string().trim().url().max(1024).refine((value) => /^https?:\/\//i.test(value))).min(1).max(100).optional(),
    parameters: z.array(z.object({
        id: z.string().regex(/^[1-9]\d{0,4}$/),
        tag: z.string().min(1).max(255).optional(),
        values: z.array(z.string().max(255).refine((value) => value.trim().length > 0)).min(1).max(100),
    }).strict()).min(1).max(500).optional(),
}).strict().refine(({ title, description, gallery, parameters }) =>
    title !== undefined || description !== undefined || gallery !== undefined || parameters !== undefined,
);

const listingUpdate = z.object({
    ...commonFields,
    ...prestashopFields,
    allegro: AllegroListingChangesSchema.optional(),
    erli: erliChangesSchema.optional(),
    emag: emagChangesSchema.optional(),
}).strict();

function hasChanges({ featureValues, ...fields }: z.infer<typeof listingUpdate>) {
    return Object.keys(fields).length > 0 || Object.keys(featureValues ?? {}).length > 0;
}

export const MarketplaceListingUpdateSchema = listingUpdate.refine(hasChanges, 'Wprowadź przynajmniej jedną zmianę w ofercie.');

const productImage = z.string().url().refine((url) => /^https?:\/\//i.test(url));
export const ManagedListingUpdateSchema = listingUpdate.extend({
    content: z.object({
        title: z.string().min(1).optional(),
        description: z.object({ html: z.string().min(1), images: z.array(productImage) }).strict().optional(),
        images: z.array(productImage).min(1).optional(),
        weight: weightSchema.optional(),
        producer: z.string().min(1).optional(),
    }).strict().refine((content) => Object.keys(content).length > 0).optional(),
}).refine(hasChanges);
