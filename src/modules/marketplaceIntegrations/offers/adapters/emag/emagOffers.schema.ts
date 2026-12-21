import { z } from 'zod';
import { EmagResponseSchema } from '../../../providers/emag/emag.response';

export const EmagOffersQuerySchema = z.object({
    limit: z.number().int().min(1).max(100).default(100),
    offset: z.number().int().nonnegative().safe().default(0),
}).strict().refine(({ limit, offset }) => offset % limit === 0, {
    message: 'Offset ofert eMAG musi wskazywać początek strony.',
    path: ['offset'],
});

export const EmagOffersSchema = EmagResponseSchema.extend({
    results: z.array(z.object({
        id: z.number().int().min(1).max(4_294_967_295).transform(String),
        part_number: z.string().nullish(),
        part_number_key: z.string().nullish(),
        status: z.union([z.literal(0), z.literal(1), z.literal(2)]),
    })).max(100),
});

const identifier = z.union([z.number().int().positive().safe(), z.string().regex(/^[1-9]\d*$/)]).transform(String);
const decimal = z.union([z.number().finite(), z.string().regex(/^-?\d+(\.\d+)?$/)]).transform(String);
const validationStatus = z.object({ value: z.number().int(), description: z.string().nullish() });
const validationStatuses = z.union([validationStatus, z.array(validationStatus)]).nullish()
    .transform((value) => Array.isArray(value) ? value : value ? [value] : []);
const imageUrl = z.string().url().refine((value) => /^https?:\/\//i.test(value));

export const emagMaxStock = 65_535;
export const emagWarehouseId = 1;
const warehouseId = identifier.pipe(z.coerce.number().int().positive().safe());
const count = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]);
const stockItem = z.object({
    warehouse_id: warehouseId,
    value: count.pipe(z.number().int().min(0).max(emagMaxStock)),
});
const handlingTimeDays = count.pipe(z.number().int().min(0).max(255));
const handlingTimeItem = z.object({
    warehouse_id: warehouseId,
    value: handlingTimeDays,
});
const numericKey = z.string().regex(/^\d+$/);
const handlingTime = z.union([
    z.array(handlingTimeItem),
    z.record(numericKey, handlingTimeItem).transform(Object.values),
    handlingTimeItem.transform((item) => [item]),
    handlingTimeDays.transform((value) => [{ warehouse_id: emagWarehouseId, value }]),
]).nullish();
const sourceLanguage = z.enum([
    'en_GB', 'ro_RO', 'pl_PL', 'bg_BG', 'hu_HU', 'de_DE', 'it_IT', 'fr_FR',
    'es_ES', 'nl_NL', 'cs_CZ', 'ru_RU', 'el_GR', 'lt_LT', 'sk_SK', 'uk_UA',
]);
const translatedListingContent = z.object({
    title: z.string().trim().min(1),
    description: z.string().trim().min(1),
}).strict();

export const EmagListingTranslationsSchema = z.object({
    RO: translatedListingContent,
    HU: translatedListingContent,
    BG: translatedListingContent,
}).strict();

export type EmagListingTranslations = z.infer<typeof EmagListingTranslationsSchema>;

const characteristic = z.object({
    id: identifier,
    value: z.union([z.string(), z.number()]).transform(String),
    tag: z.string().nullish(),
});
const characteristicFlag = z.union([z.boolean(), z.literal(0), z.literal(1)]).transform((value) => value === true || value === 1);

export const EmagOfferIdSchema = z.string().regex(/^[1-9]\d*$/).transform(Number)
    .pipe(z.number().int().min(1).max(4_294_967_295));

export const EmagOfferDetailsSchema = EmagResponseSchema.extend({
    results: z.array(z.object({
        id: identifier,
        name: z.string().nullish(),
        part_number: z.string().nullish(),
        part_number_key: z.string().nullish(),
        category_id: identifier.nullish(),
        source_language: sourceLanguage.nullish().catch(null),
        brand: z.string().nullish(),
        description: z.string().nullish(),
        sale_price: decimal.nullish(),
        currency: z.string().regex(/^[A-Z]{3}$/).nullish(),
        vat_id: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]).transform(String).nullish(),
        status: z.union([z.literal(0), z.literal(1), z.literal(2)]),
        general_stock: count.pipe(z.number().int()).nullish(),
        estimated_stock: count.pipe(z.number().int()).nullish(),
        stock: z.union([z.array(stockItem), z.record(numericKey, stockItem).transform(Object.values)]).nullish().catch(null),
        handling_time: handlingTime.catch(null),
        family: z.object({ id: identifier }).nullish().catch(null),
        images: z.array(z.object({
            url: imageUrl,
            display_type: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
        })).nullish(),
        characteristics: z.array(characteristic).nullish(),
        ean: z.array(z.string()).nullish(),
        warranty: z.number().int().nullish(),
        ownership: z.union([z.boolean(), z.literal(1), z.literal(2)]).nullish()
            .transform((value) => value === null || value === undefined ? null : value === true || value === 1),
        validation_status: validationStatuses,
        offer_validation_status: validationStatuses,
        translation_validation_status: validationStatuses,
    })).max(2),
});

export const EmagListingCategoriesSchema = EmagResponseSchema.extend({
    results: z.array(z.object({
        id: identifier,
        name: z.string(),
        is_allowed: characteristicFlag,
        parent_id: z.union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/)]).nullish(),
    })),
});

export const EmagOfferCategorySchema = EmagResponseSchema.extend({
    results: z.array(z.object({
        id: identifier,
        name: z.string(),
        characteristics: z.array(z.object({
            id: identifier,
            name: z.string(),
            type_id: z.number().int().nullish().catch(null),
            is_mandatory: characteristicFlag.nullish().catch(null),
            allow_new_value: characteristicFlag.nullish().catch(null),
            values: z.array(z.union([z.string(), z.number()]).transform(String)).nullish().catch(null),
            tags: z.array(z.unknown()).nullish().catch(null),
        })).nullish(),
        family_types: z.array(z.object({
            characteristics: z.array(z.object({ characteristic_id: identifier })).nullish(),
        })).nullish().catch(null),
    })),
});

export type EmagOfferDetails = z.infer<typeof EmagOfferDetailsSchema>['results'][number];
export type EmagOfferCategory = z.infer<typeof EmagOfferCategorySchema>['results'][number];
export type EmagOfferPatch = {
    sale_price?: number;
    currency_type?: 'EUR' | 'PLN';
    stock?: z.infer<typeof stockItem>[];
    status?: 0 | 1;
};
export type EmagProductSave = {
    brand?: string;
    status: EmagOfferDetails['status'];
    sale_price: number;
    currency_type?: EmagOfferPatch['currency_type'];
    vat_id: number;
    stock: z.infer<typeof stockItem>[];
    handling_time: z.infer<typeof handlingTimeItem>[];
    source_language?: z.infer<typeof sourceLanguage>;
    name?: string;
    description?: string;
    images?: { url: string; display_type: 0 | 1 | 2 }[];
    images_overwrite?: 1;
    characteristics?: { id: number; value: string; tag?: string }[];
};
