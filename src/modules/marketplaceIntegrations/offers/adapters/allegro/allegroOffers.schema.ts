import { z } from 'zod';

const imageUrl = z.string().url().refine((value) => /^https?:\/\//i.test(value));
const reference = z.object({ id: z.string() });
const parameter = z.object({
    id: z.string(),
    name: z.string(),
    values: z.array(z.string()).nullish(),
    valuesIds: z.array(z.string()).nullish(),
    rangeValue: z.object({ from: z.string(), to: z.string() }).nullish(),
});
const validationMessage = z.object({ code: z.string(), userMessage: z.string().nullish() });

export const AllegroPublicationOperationIdSchema = z.string().uuid();

export const AllegroPublicationSchema = z.object({
    id: z.string().min(1),
    publication: z.object({ status: z.enum(['INACTIVE', 'ACTIVATING', 'ACTIVE', 'ENDED']) }),
    validation: z.object({ errors: z.array(validationMessage).nullish() }).nullish(),
});

export const AllegroPublicationErrorsSchema = z.object({
    errors: z.array(validationMessage),
});

export const AllegroOfferDetailsSchema = z.object({
    id: z.string().min(1),
    name: z.string(),
    external: z.object({ id: z.string().nullish() }).nullish(),
    category: reference,
    publication: z.object({ status: z.enum(['INACTIVE', 'ACTIVATING', 'ACTIVE', 'ENDED']) }),
    sellingMode: z.object({
        price: z.object({ amount: z.string(), currency: z.string() }).nullish(),
    }).nullish(),
    stock: z.object({ available: z.number().int().nonnegative(), unit: z.string() }).nullish(),
    images: z.array(imageUrl).nullish(),
    description: z.object({ sections: z.array(z.object({
        items: z.array(z.discriminatedUnion('type', [
            z.object({ type: z.literal('TEXT'), content: z.string() }),
            z.object({ type: z.literal('IMAGE'), url: imageUrl }),
        ])),
    })) }).nullish(),
    parameters: z.array(parameter).nullish(),
    productSet: z.array(z.object({
        product: z.object({ id: z.string().nullish(), parameters: z.array(parameter).nullish() }),
        quantity: z.object({ value: z.number() }).nullish(),
        responsibleProducer: reference.nullish(),
        responsiblePerson: reference.nullish(),
        safetyInformation: z.object({ type: z.string(), description: z.string().nullish() }).nullish(),
    })).nullish(),
    compatibilityList: z.object({ items: z.array(z.object({ text: z.string().nullish() })).nullish() }).nullish(),
    validation: z.object({
        errors: z.array(validationMessage).nullish(),
        warnings: z.array(validationMessage).nullish(),
    }).nullish(),
});

export const AllegroOfferCategorySchema = z.object({ id: z.string(), name: z.string() });
export type AllegroOfferDetails = z.infer<typeof AllegroOfferDetailsSchema>;

export const AllegroOffersQuerySchema = z.object({
    limit: z.number().int().min(1).max(1000).default(1000),
    offset: z.number().int().min(0).max(9_999_999).default(0),
}).strict().refine(({ limit, offset }) => offset + limit <= 10_000_000, {
    message: 'Suma offset i limit nie może przekraczać 10 000 000.',
    path: ['offset'],
});

export const AllegroOffersSchema = z.object({
    offers: z.array(z.object({
        id: z.string().min(1).max(255),
        publication: z.object({
            status: z.enum(['INACTIVE', 'ACTIVATING', 'ACTIVE', 'ENDED']),
        }),
        external: z.object({
            id: z.string().max(100).nullish(),
        }).nullish(),
    })).max(1000),
    count: z.number().int().min(0).max(1000),
    totalCount: z.number().int().nonnegative(),
}).refine(({ offers, count }) => offers.length === count, {
    message: 'Liczba ofert nie zgadza się z zawartością odpowiedzi Allegro.',
    path: ['count'],
});
