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

export const EmagOfferIdSchema = z.string().regex(/^[1-9]\d*$/).transform(Number)
    .pipe(z.number().int().min(1).max(4_294_967_295));

export const EmagOfferDetailsSchema = EmagResponseSchema.extend({
    results: z.array(z.object({
        id: identifier,
        name: z.string().nullish(),
        part_number: z.string().nullish(),
        part_number_key: z.string().nullish(),
        category_id: identifier.nullish(),
        brand: z.string().nullish(),
        description: z.string().nullish(),
        sale_price: decimal.nullish(),
        currency: z.string().regex(/^[A-Z]{3}$/).nullish(),
        vat_id: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]).transform(String).nullish(),
        status: z.union([z.literal(0), z.literal(1), z.literal(2)]),
        general_stock: z.number().int().nullish(),
        estimated_stock: z.number().int().nullish(),
        images: z.array(z.object({
            url: imageUrl,
            display_type: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
        })).nullish(),
        characteristics: z.array(z.object({ id: identifier, value: z.union([z.string(), z.number()]).transform(String), tag: z.string().nullish() })).nullish(),
        ean: z.array(z.string()).nullish(),
        warranty: z.number().int().nullish(),
        ownership: z.union([z.boolean(), z.literal(1), z.literal(2)]).nullish()
            .transform((value) => value === null || value === undefined ? null : value === true || value === 1),
        validation_status: validationStatuses,
        offer_validation_status: validationStatuses,
        translation_validation_status: validationStatuses,
    })).max(2),
});

export const EmagOfferCategorySchema = EmagResponseSchema.extend({
    results: z.array(z.object({
        id: identifier,
        name: z.string(),
        characteristics: z.array(z.object({ id: identifier, name: z.string() })).nullish(),
    })),
});

export const EmagVatRatesSchema = EmagResponseSchema.extend({
    results: z.array(z.object({
        vat_id: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]).transform(String),
        vat_rate: decimal.refine((value) => Number(value) >= 0 && Number(value) <= 1, 'Nieprawidłowa ułamkowa stawka VAT eMAG.'),
    })),
});

export type EmagOfferDetails = z.infer<typeof EmagOfferDetailsSchema>['results'][number];
export type EmagOfferCategory = z.infer<typeof EmagOfferCategorySchema>['results'][number];
