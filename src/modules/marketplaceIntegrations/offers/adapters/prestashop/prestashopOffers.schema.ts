import { z } from 'zod';

export const PrestashopOffersQuerySchema = z.object({
    limit: z.number().int().min(1).max(200).default(200),
    offset: z.number().int().nonnegative().safe().default(0),
}).strict();

const identifierSchema = z.union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive().safe()]).transform(String);
const booleanSchema = z.union([z.boolean(), z.literal('0'), z.literal('1'), z.literal(0), z.literal(1)])
    .transform((value) => value === true || value === '1' || value === 1);
// The PrestaShop Webservice JSON renderer can omit active when its value is 0.
const productActiveSchema = booleanSchema.default(false);

export const PrestashopOffersSchema = z.union([
    z.object({
        products: z.array(z.object({
            id: identifierSchema,
            reference: z.string().max(64).nullish(),
            active: productActiveSchema,
            state: booleanSchema,
        })).max(200),
    }),
    // The Webservice JSON renderer returns [] when a collection has no results.
    z.array(z.never()).length(0).transform(() => ({ products: [] })),
]);

const nonnegativeIdentifier = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative().safe()]).transform(String);
const localizedText = z.union([z.string(), z.array(z.object({ id: identifierSchema, value: z.string() }))]);
const optionalLocalizedText = z.union([
    z.string(),
    z.array(z.object({ id: identifierSchema, value: z.string().nullish().transform((value) => value ?? '') })),
]).nullish().transform((value) => value ?? '');
const decimal = z.union([z.string().regex(/^-?\d+(\.\d+)?$/), z.number().finite()]).transform(String);
const featureAssociation = z.object({ id: identifierSchema, id_feature_value: identifierSchema });
export const PrestashopOfferDetailsSchema = z.object({ product: z.object({
    id: identifierSchema,
    reference: z.string().nullish(),
    ean13: z.string().nullish(),
    manufacturer_name: z.string().nullish(),
    active: productActiveSchema,
    state: booleanSchema,
    name: localizedText,
    description: localizedText.nullish(),
    description_short: localizedText.nullish(),
    price: decimal.default('0'),
    id_default_image: z.union([nonnegativeIdentifier, z.literal(false).transform(() => null)]).nullish(),
    id_category_default: nonnegativeIdentifier,
    associations: z.object({
        images: z.array(z.object({ id: identifierSchema })).optional(),
        stock_availables: z.array(z.object({ id: identifierSchema, id_product_attribute: nonnegativeIdentifier })).optional(),
        product_features: z.array(featureAssociation).optional(),
    }).optional(),
}) });

export const PrestashopOfferPublicationSchema = z.object({
    product: PrestashopOfferDetailsSchema.shape.product.pick({ id: true, active: true, state: true }),
});

export const PrestashopOfferForEditSchema = z.object({
    product: PrestashopOfferDetailsSchema.shape.product.pick({
        id: true, name: true, reference: true, ean13: true, description: true, description_short: true, id_default_image: true, price: true,
    }).extend({
        id_category_default: nonnegativeIdentifier.default('0'),
        associations: z.object({
            categories: z.array(z.object({ id: identifierSchema })).optional(),
            product_features: z.array(featureAssociation).optional(),
            stock_availables: z.array(z.object({ id: identifierSchema, id_product_attribute: nonnegativeIdentifier.default('0') })).optional(),
            images: z.array(z.object({ id: identifierSchema })).optional(),
        }).optional(),
    }),
});

export const PrestashopLanguagesSchema = z.union([
    z.object({ languages: z.array(z.object({ id: identifierSchema })) }),
    z.tuple([]).transform(() => ({ languages: [] })),
]);
export const PrestashopOfferCategorySchema = z.object({ category: z.object({ id: identifierSchema, name: localizedText }) });
export const PrestashopOfferCategoriesSchema = z.union([
    z.object({ categories: z.array(PrestashopOfferCategorySchema.shape.category.extend({
        id_parent: nonnegativeIdentifier.default('0'),
        level_depth: nonnegativeIdentifier.transform(Number).optional(),
    })) }),
    z.tuple([]).transform(() => ({ categories: [] })),
]);
export const PrestashopOfferStockSchema = z.object({ stock_available: z.object({
    id_product: identifierSchema,
    // PrestaShop's JSON renderer filters out zero-valued fields with array_filter().
    id_product_attribute: nonnegativeIdentifier.default('0'),
    quantity: z.union([z.string().regex(/^-?\d+$/), z.number().int()]).transform(Number).default(0),
}) });
export const PrestashopProductFeaturesSchema = z.union([
    z.object({ product_features: z.array(z.object({ id: identifierSchema, name: optionalLocalizedText })) }),
    z.tuple([]).transform(() => ({ product_features: [] })),
]);
export const PrestashopProductFeatureValuesSchema = z.object({ product_feature_values: z.array(z.object({ id: identifierSchema, value: localizedText })) });
export const PrestashopEditableFeatureValuesSchema = z.union([
    z.object({
        product_feature_values: z.array(z.object({
            id: identifierSchema,
            id_feature: identifierSchema,
            custom: z.union([booleanSchema, z.literal('').transform(() => false)]).nullish().transform((value) => value ?? false),
            value: optionalLocalizedText,
        })),
    }),
    z.tuple([]).transform(() => ({ product_feature_values: [] })),
]);

export type PrestashopOfferDetails = z.infer<typeof PrestashopOfferDetailsSchema>['product'];
export type PrestashopOfferForEdit = z.infer<typeof PrestashopOfferForEditSchema>['product'];
export type PrestashopLocalizedText = z.infer<typeof localizedText>;
export type PrestashopCategoryForEdit = z.infer<typeof PrestashopOfferCategoriesSchema>['categories'][number];
export type PrestashopFeatureDefinition = z.infer<typeof PrestashopProductFeaturesSchema>['product_features'][number];
export type PrestashopFeatureValue = z.infer<typeof PrestashopProductFeatureValuesSchema>['product_feature_values'][number];
export type PrestashopEditableFeatureValue = z.infer<typeof PrestashopEditableFeatureValuesSchema>['product_feature_values'][number];
