import { z } from 'zod';
import { UuidSchema } from '../../../shared/schema/commonSchema';
import { dimensionSchema, weightSchema } from '../../../shared/schema/productMeasurements.schema';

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
    length: dimensionSchema,
    weight: weightSchema,
}).strict();

export type BolmaPublicationDTO = z.infer<typeof BolmaPublicationSchema>;

export const BolmaCategoryQuerySchema = z.object({
    carModelId: UuidSchema,
    carGenerationId: UuidSchema.optional(),
}).strict();
