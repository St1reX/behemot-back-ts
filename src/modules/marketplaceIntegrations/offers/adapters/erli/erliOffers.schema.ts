import { z } from 'zod';

export const ErliOffersQuerySchema = z.object({
    limit: z.number().int().min(1).max(200).default(200),
    offset: z.number().int().nonnegative().safe().default(0),
}).strict();

export const ErliOffersSchema = z.array(z.object({
    externalId: z.union([z.string().min(1).max(1023), z.number().finite()]).transform(String),
    marketplaceId: z.number().int().positive().safe(),
    sku: z.string().max(200).nullish(),
    slug: z.string(),
    status: z.enum(['active', 'inactive']).nullable(),
    archived: z.boolean().nullish(),
})).max(200);

const imageUrl = z.string().url().refine((value) => /^https?:\/\//i.test(value));
const identifier = z.union([z.string(), z.number().finite()]).transform(String);
const attributeType = z.enum(['number', 'range', 'dictionary', 'string']);
const attributeId = z.number().int().positive().safe();
const attributeValues = z.array(z.string());

export const ErliListingCategoriesSchema = z.array(z.object({
    id: z.number().int().safe(),
    name: z.string(),
    leaf: z.boolean(),
    breadcrumb: z.array(z.object({ id: z.number().int().safe(), name: z.string() })),
}));

export const ErliListingShippingRatesSchema = z.array(z.object({ id: identifier, name: z.string() }));

const categoryAttribute = z.object({
    id: attributeId,
    name: z.string(),
    type: attributeType,
    required: z.boolean().optional(),
    variantable: z.boolean().optional(),
    sameValueForcedOnVariants: z.boolean().optional(),
    maxValues: z.number().int().min(0).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    precision: z.number().int().nonnegative().optional(),
    unit: z.string().nullish(),
});
const attributeDictionary = z.object({
    id: attributeId,
    values: attributeValues.nullish(),
    valueIds: z.array(identifier).nullish(),
}).refine(({ values, valueIds }) => (values?.length ?? 0) === (valueIds?.length ?? 0));

export const ErliCategoryAttributesSchema = z.array(z.union([categoryAttribute, z.array(categoryAttribute)])).transform((rows) => rows.flat());
export const ErliAttributeDictionariesSchema = z.array(z.union([attributeDictionary, z.array(attributeDictionary)])).transform((rows) => rows.flat());

const externalAttributeFields = {
    id: identifier,
    name: z.string().optional(),
    source: z.enum(['shop', 'allegro', 'marketplace']).optional(),
    index: z.number().int().optional(),
};
const externalNumber = z.number().min(-2_000_000_000).max(2_000_000_000);
export const ErliExternalAttributesSchema = z.array(z.discriminatedUnion('type', [
    z.object({ ...externalAttributeFields, type: z.literal('number'), values: z.array(externalNumber), unit: z.string().optional() }).strict(),
    z.object({ ...externalAttributeFields, type: z.literal('range'), values: z.object({ from: externalNumber, to: externalNumber }).strict(), unit: z.string().optional() }).strict(),
    z.object({ ...externalAttributeFields, type: z.literal('dictionary'), values: z.array(z.object({ id: identifier, name: z.string().optional() }).strict()) }).strict(),
    z.object({ ...externalAttributeFields, type: z.literal('string'), values: attributeValues }).strict(),
])).nullable();

export const ErliOfferDetailsSchema = z.object({
    weight: z.number().nullish(),
    externalId: identifier,
    marketplaceId: z.number().int().positive().safe().nullish(),
    slug: z.string().nullish(),
    name: z.string(),
    sku: z.string().nullish(),
    ean: z.string().nullish(),
    price: z.number().int().nullable(),
    currency: z.enum(['PLN', 'EUR']),
    stock: z.number().int(),
    status: z.enum(['active', 'inactive']).nullable(),
    archived: z.boolean().nullish(),
    images: z.array(z.object({
        url: imageUrl,
        internalUrl: z.union([imageUrl, z.literal('')]).nullish(),
        originalExternalUrl: z.union([imageUrl, z.literal('')]).nullish(),
    })),
    description: z.object({ sections: z.array(z.object({
        items: z.array(z.discriminatedUnion('type', [
            z.object({ type: z.literal('TEXT'), content: z.string() }),
            z.object({ type: z.literal('IMAGE'), url: imageUrl }),
        ])),
    })) }).nullish(),
    externalDescription: z.string().nullish(),
    frozen: z.record(z.boolean().nullish()).nullish(),
    externalAttributes: z.unknown().optional(),
    externalVariantGroup: z.object({
        source: z.enum(['marketplace', 'integration']).optional(),
        attributes: z.array(z.union([z.literal('thumbnail'), z.number().int().nonnegative()])),
    }).nullish(),
    attributes: z.array(z.object({
        id: identifier.optional(),
        name: z.string(),
        values: z.union([z.array(z.union([z.string(), z.number()])), z.object({ from: z.number(), to: z.number() })]),
        valueIds: z.array(identifier).nullish(),
        unit: z.string().nullish(),
    })),
    categories: z.array(z.array(z.object({ id: identifier, name: z.string() }))),
    buyableProblems: z.array(z.string()),
    dispatchTime: z.object({ period: z.number(), unit: z.enum(['hour', 'day', 'month']).optional() }).nullish(),
});

export type ErliOfferDetails = z.infer<typeof ErliOfferDetailsSchema>;
export type ErliExternalAttribute = NonNullable<z.infer<typeof ErliExternalAttributesSchema>>[number];
