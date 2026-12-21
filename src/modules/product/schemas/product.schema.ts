import { z } from 'zod';
import { UuidSchema } from '../../../shared/schema/commonSchema';
import { decimalSchema, dimensionSchema, weightSchema } from '../../../shared/schema/productMeasurements.schema';
import { ProductSide } from '@prisma/client';
import { ProductFitmentFieldsSchema } from '../../productFitment/schemas/productFitment.schema';
import { EmagListingTranslationsSchema } from '../../marketplaceIntegrations/offers/adapters/emag/emagOffers.schema';
import { ManagedListingUpdateSchema, MarketplaceListingDraftSettingsSchema, MarketplaceListingUpdateSchema } from '../../marketplaceIntegrations/offers/schemas/offersUpdate.schema';
import { BolmaPublicationSchema } from '../../bolma/schemas/bolma.schema';

const imageUrlSchema = z.string().url().refine((url) => /^https?:\/\//i.test(url), 'Użyj adresu HTTP lub HTTPS.');

export const CreateProductSchema = z.object({
    isManagedByBehemot: z.boolean().optional(),
    includePhotosInDescription: z.boolean().optional(),
    imagesUrls: z.array(imageUrlSchema),
    descriptionImagesUrls: z.array(imageUrlSchema),
    price: decimalSchema,
    quantity: z.number().int().nonnegative().max(2147483647).optional(),
    customName: z.string().min(1).max(255).nullable(),
    customSummary: z.string().nullable().optional(),
    customDescription: z.string().nullable().optional(),
    internalNote: z.string().nullable(),
    side: z.nativeEnum(ProductSide),
    weight: weightSchema,
    length: dimensionSchema,
    width: dimensionSchema,
    height: dimensionSchema.nullable(),
    sku: z.string().trim().min(1),
    ean: z.string({ message: 'Uzupełnij kod EAN.' }).trim().min(1, 'Uzupełnij kod EAN.'),
    oem: z.array(z.string().min(1)),
    warehouseLocation: z.string().min(1),
    warehouseId: UuidSchema,
    listingTemplateId: UuidSchema,
    departmentId: UuidSchema,
    producerId: UuidSchema,
    productFitments: z.array(ProductFitmentFieldsSchema).optional().superRefine((fitments, ctx) => {
        if (!fitments) return;
        if (fitments.length && fitments.filter((fitment) => fitment.isPrimary).length !== 1) {
            ctx.addIssue({ code: 'custom', message: 'Wybierz dokładnie jedno główne dopasowanie.' });
        }
        const ids = fitments.flatMap((fitment) => fitment.id ? [fitment.id] : []);
        if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Powtórzone identyfikatory dopasowań.' });
    }),
}).strict();

export type CreateProductDTO = z.infer<typeof CreateProductSchema>;

export const PreviewProductListingSchema = CreateProductSchema.pick({
    sku: true,
    ean: true,
    price: true,
    side: true,
    weight: true,
    length: true,
    width: true,
    warehouseLocation: true,
    listingTemplateId: true,
    departmentId: true,
    producerId: true,
    oem: true,
}).extend({
    customName: z.string().trim().min(1).max(255),
    height: dimensionSchema,
    quantity: z.number().int().nonnegative().max(2147483647),
    carModelId: UuidSchema,
    carGenerationId: UuidSchema.nullable(),
});

export type PreviewProductListingDTO = z.infer<typeof PreviewProductListingSchema>;

export const UpdateProductSchema = CreateProductSchema.omit({ quantity: true });

export type UpdateProductDTO = z.infer<typeof UpdateProductSchema>;

const ProductListingCreationSchema = z.object({
    includePhotosInDescription: z.boolean().optional(),
    emagTranslations: z.array(PreviewProductListingSchema.pick({ carModelId: true, carGenerationId: true }).extend({
        translations: EmagListingTranslationsSchema,
    }).strict()).min(1).optional(),
    integrations: z.array(MarketplaceListingDraftSettingsSchema).min(1)
        .refine((integrations) => new Set(integrations.map(({ integrationId }) => integrationId)).size === integrations.length),
}).strict();

export type ProductListingCreationDTO = z.infer<typeof ProductListingCreationSchema>;

export const ProductListingParamsSchema = z.object({ id: UuidSchema, listingId: UuidSchema });
export const RetryProductListingSchema = z.object({
    confirmMissingAllegroDraft: z.boolean().optional(),
    settings: MarketplaceListingDraftSettingsSchema.optional(),
    price: decimalSchema.positive().optional(),
}).strict();
export type RetryProductListingDTO = z.infer<typeof RetryProductListingSchema>;

export const ProductListingDraftSnapshotSchema = z.object({
    category: z.string().nullable().optional(),
    confirmedFields: z.object({ category: z.boolean().optional() }).optional(),
    draftCreation: z.object({
        attemptId: UuidSchema,
        settings: MarketplaceListingDraftSettingsSchema,
        submissionStarted: z.boolean(),
        submittedSku: z.string().optional(),
    }),
});

// JSON requests already contain the product; multipart carries it in the data field.
function parseProductBody(body: unknown, context: z.RefinementCtx) {
    if (!body || typeof body !== 'object' || !('data' in body)) return body;

    const multipartBody = z.object({ data: z.string() }).strict().safeParse(body);
    if (!multipartBody.success) {
        context.addIssue({ code: z.ZodIssueCode.custom, message: 'Prześlij dane produktu w polu data.' });
        return z.NEVER;
    }

    try {
        return JSON.parse(multipartBody.data.data);
    } catch {
        context.addIssue({ code: z.ZodIssueCode.custom, message: 'Pole data musi zawierać poprawny JSON produktu.' });
        return z.NEVER;
    }
}

export const CreateProductRequestSchema = z.preprocess(parseProductBody, CreateProductSchema.extend({
    listingCreation: ProductListingCreationSchema.optional(),
    bolmaPublication: BolmaPublicationSchema.optional(),
}));
const listingInput = MarketplaceListingUpdateSchema.refine((input) => {
    if (Object.keys(input).length !== 1) return false;
    if (input.allegro) return !input.allegro.description && !(input.allegro.categoryId && input.allegro.parameters);
    if (input.erli) return Boolean(input.erli.parameters) && Object.keys(input.erli).length === 1;
    return Boolean(input.emag?.parameters) && Object.keys(input.emag ?? {}).length === 2;
}, 'Wybierz wyłącznie kategorię lub parametry oferty.');

export const RetryProductListingUpdateSchema = z.object({
    price: decimalSchema.positive().optional(),
    input: listingInput.optional(),
}).strict();
export type RetryProductListingUpdateDTO = z.infer<typeof RetryProductListingUpdateSchema>;

const listingChanges = z.array(z.object({
    listingId: UuidSchema,
    input: listingInput,
}).strict()).refine((changes) => new Set(changes.map(({ listingId }) => listingId)).size === changes.length);

export type ProductListingChanges = z.infer<typeof listingChanges>;
export const UpdateProductRequestSchema = z.preprocess(parseProductBody, UpdateProductSchema.extend({
    listingChanges: listingChanges.optional(),
    listingCreation: ProductListingCreationSchema.omit({ includePhotosInDescription: true }).optional(),
    bolmaPublication: BolmaPublicationSchema.optional(),
}));
export type ProductListingEdit = Pick<z.infer<typeof UpdateProductRequestSchema>, 'listingChanges' | 'listingCreation' | 'bolmaPublication'>;

export const ProductListingUpdateSnapshotSchema = z.object({
    pendingUpdate: z.object({
        attemptId: UuidSchema.optional(), input: ManagedListingUpdateSchema,
        contentVersion: z.number().int(), verifyDraft: z.boolean().optional(),
    }).refine(({ input, verifyDraft }) => verifyDraft || Object.keys(input).length > 0),
});
export type PendingListingUpdate = z.infer<typeof ProductListingUpdateSnapshotSchema>['pendingUpdate'];

export const UpdateProductDetailsSchema = CreateProductSchema.pick({
    customName: true,
    internalNote: true,
    ean: true,
    oem: true,
}).extend({
    price: decimalSchema.nullable(),
    side: z.nativeEnum(ProductSide).nullable(),
    weight: weightSchema.nullable(),
    length: dimensionSchema.nullable(),
    width: dimensionSchema.nullable(),
    height: dimensionSchema.nullable(),
    warehouseLocation: CreateProductSchema.shape.warehouseLocation.nullable(),
    warehouseId: UuidSchema.nullable(),
    departmentId: UuidSchema.nullable(),
    producerId: UuidSchema.nullable(),
}).partial().refine((data) => Object.keys(data).length > 0, 'Podaj co najmniej jedno pole do zmiany.');

export type UpdateProductDetailsDTO = z.infer<typeof UpdateProductDetailsSchema>;

// Internal import contract; it is deliberately not exposed by product routes.
export const ImportProductSchema = CreateProductSchema.omit({ isManagedByBehemot: true, includePhotosInDescription: true }).extend({
    price: decimalSchema.nullable().default(null),
    quantity: z.number().int().nonnegative().nullable().default(null),
    side: z.nativeEnum(ProductSide).nullable().default(null),
    weight: weightSchema.nullable().default(null),
    length: dimensionSchema.nullable().default(null),
    width: dimensionSchema.nullable().default(null),
    height: dimensionSchema.nullable().default(null),
    warehouseLocation: z.string().min(1).nullable().default(null),
    warehouseId: UuidSchema.nullable().default(null),
    listingTemplateId: UuidSchema.nullable().default(null),
    departmentId: UuidSchema.nullable().default(null),
    producerId: UuidSchema.nullable().default(null),
    imagesUrls: z.array(imageUrlSchema).default([]),
    descriptionImagesUrls: z.array(imageUrlSchema).default([]),
    oem: z.array(z.string().min(1)).default([]),
    customName: z.string().min(1).max(255).nullable().default(null),
    internalNote: z.string().nullable().default(null),
    ean: CreateProductSchema.shape.ean.nullable().default(null),
});

export type ImportProductDTO = z.infer<typeof ImportProductSchema>;
