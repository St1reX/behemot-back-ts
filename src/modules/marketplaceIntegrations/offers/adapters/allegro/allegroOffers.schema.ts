import { z } from 'zod';
import { AllegroValidationMessageSchema } from '../../../providers/allegro/allegro.errors';

const imageUrl = z.string().url().refine((value) => /^https?:\/\//i.test(value));
const reference = z.object({ id: z.string() });
const publication = z.object({ status: z.enum(['INACTIVE', 'ACTIVATING', 'ACTIVE', 'ENDED']) });
const parameterCondition = z.object({
    parametersWithValue: z.array(z.object({ id: z.string(), oneOfValueIds: z.array(z.string()) })).nullish(),
    parametersWithoutValue: z.array(z.object({ id: z.string() })).nullish(),
});
const parameter = z.object({
    id: z.string(),
    name: z.string(),
    values: z.array(z.string()).nullish(),
    valuesIds: z.array(z.string()).nullish(),
    rangeValue: z.object({ from: z.string(), to: z.string() }).nullish(),
    options: z.object({ isTrusted: z.boolean().optional() }).nullish(),
});

export const AllegroCategoryParametersSchema = z.object({
    parameters: z.array(z.object({
        id: z.string(),
        name: z.string(),
        type: z.string(),
        required: z.boolean(),
        requiredIf: parameterCondition.nullish(),
        displayedIf: parameterCondition.nullish(),
        unit: z.string().nullish(),
        options: z.object({
            describesProduct: z.boolean(),
            ambiguousValueId: z.string().nullish(),
            customValuesEnabled: z.boolean().optional(),
            dependsOnParameterId: z.string().nullish(),
        }),
        dictionary: z.array(z.object({ id: z.string(), value: z.string(), dependsOnValueIds: z.array(z.string()).nullish() })).nullish(),
        restrictions: z.object({
            multipleChoices: z.boolean().optional(),
            allowedNumberOfValues: z.number().optional(),
            minLength: z.number().optional(),
            maxLength: z.number().optional(),
            range: z.boolean().optional(),
            min: z.number().optional(),
            max: z.number().optional(),
            precision: z.number().optional(),
        }).nullish(),
    })),
});

const catalogCategory = reference.extend({ path: z.array(reference.extend({ name: z.string() })).nullish() });
export const AllegroCatalogProductSchema = z.object({
    category: catalogCategory.extend({ similar: z.array(catalogCategory).nullish() }),
    parameters: z.array(z.object({
        id: z.string(),
        options: z.object({ identifiesProduct: z.boolean().optional(), isTrusted: z.boolean().optional() }).nullish(),
    })),
});

export const AllegroUploadedImageSchema = z.object({ location: imageUrl });

export const AllegroPublicationOperationIdSchema = z.string().uuid();

export const AllegroPublicationSchema = z.object({
    id: z.string().min(1),
    publication,
    validation: z.object({ errors: z.array(AllegroValidationMessageSchema).nullish() }).nullish(),
});

export const AllegroOfferDetailsSchema = z.object({
    id: z.string().min(1),
    name: z.string(),
    external: z.object({ id: z.string().nullish() }).nullish(),
    category: reference,
    publication,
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
        product: z.object({
            id: z.string().nullish(),
            parameters: z.array(parameter).nullish(),
        }),
        quantity: z.object({ value: z.number() }).nullish(),
        responsibleProducer: reference.nullish(),
        responsiblePerson: reference.nullish(),
        safetyInformation: z.object({
            type: z.string(),
            description: z.string().nullish(),
            attachments: z.array(reference).nullish(),
        }).nullish(),
        marketedBeforeGPSRObligation: z.boolean().nullish(),
        deposits: z.array(z.object({ id: z.string(), quantity: z.number() })).nullish(),
        composition: z.object({
            mode: z.string(),
            components: z.array(z.object({
                name: z.string(),
                ingredients: z.array(z.object({ name: z.string() })),
            })).nullish(),
        }).nullish(),
    })).nullish(),
    validation: z.object({
        errors: z.array(AllegroValidationMessageSchema).nullish(),
        warnings: z.array(AllegroValidationMessageSchema).nullish(),
    }).nullish(),
});

export const AllegroOfferCategorySchema = z.object({ id: z.string(), name: z.string() });
export type AllegroOfferDetails = z.infer<typeof AllegroOfferDetailsSchema>;
export type AllegroOfferParameter = z.infer<typeof parameter>;
export type AllegroCatalogProduct = z.infer<typeof AllegroCatalogProductSchema>;
export type AllegroCategoryParameter = z.infer<typeof AllegroCategoryParametersSchema>['parameters'][number];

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
        publication,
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
