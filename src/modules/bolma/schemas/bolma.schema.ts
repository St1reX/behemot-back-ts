import { z } from 'zod';
import { UuidSchema } from '../../../shared/schema/commonSchema';
import { decimalSchema, dimensionSchema, weightSchema } from '../../../shared/schema/productMeasurements.schema';

const BolmaCategorySchema = z.discriminatedUnion('action', [
    z.object({ action: z.literal('select'), categoryId: z.string().regex(/^(001001|001004)\d{6}$/u) }).strict(),
    z.object({ action: z.literal('create'), branchId: z.enum(['001001', '001004']) }).strict(),
]);

export const BolmaPublicationSchema = z.object({
    fitments: z.array(z.object({
        carModelId: UuidSchema,
        carGenerationId: UuidSchema.nullable(),
        category: BolmaCategorySchema,
    }).strict()).min(1).superRefine((fitments, ctx) => {
        const vehicles = new Set<string>();
        const categories = new Set<string>();
        fitments.forEach(({ carModelId, carGenerationId, category }, index) => {
            const vehicle = `${carModelId}/${carGenerationId ?? ''}`;
            if (vehicles.has(vehicle)) {
                ctx.addIssue({ code: 'custom', path: [index], message: 'Powtórzone dopasowanie w publikacji Bolmy.' });
            }
            vehicles.add(vehicle);
            if (category.action === 'select') {
                if (categories.has(category.categoryId)) {
                    ctx.addIssue({ code: 'custom', path: [index, 'category'], message: 'Każde dopasowanie wymaga osobnej kategorii Bolmy.' });
                }
                categories.add(category.categoryId);
            }
        });
    }),
}).strict();

export type BolmaPublicationDTO = z.infer<typeof BolmaPublicationSchema>;

const bolmaFields = z.object({
    title: z.string().trim().min(1).max(255),
    warehouseLocation: z.string().min(1).max(1000),
    department: z.string().trim().toUpperCase().min(1).max(2),
    grossPrice: decimalSchema,
    length: dimensionSchema,
    weight: weightSchema,
});

export const BolmaPendingFieldsSchema = z.array(bolmaFields.keyof()).min(1);
export const BolmaProductUpdateSchema = bolmaFields.partial().strict().refine((data) => Object.keys(data).length > 0);

export type BolmaProductUpdate = z.infer<typeof BolmaProductUpdateSchema>;

export const BolmaCategoryQuerySchema = z.object({
    carModelId: UuidSchema,
    carGenerationId: UuidSchema.optional(),
}).strict();
