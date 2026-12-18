import { z } from 'zod';
import { UuidSchema } from '../../../shared/schema/commonSchema';
import { dimensionSchema, weightSchema } from '../../../shared/schema/productMeasurements.schema';

const BolmaCategorySchema = z.discriminatedUnion('action', [
    z.object({ action: z.literal('select'), categoryId: z.string().regex(/^(001001|001004)\d{6}$/u) }).strict(),
    z.object({ action: z.literal('create'), branchId: z.enum(['001001', '001004']) }).strict(),
]);

export const BolmaPublicationSchema = z.object({
    category: BolmaCategorySchema,
    length: dimensionSchema,
    weight: weightSchema,
}).strict();

export type BolmaPublicationDTO = z.infer<typeof BolmaPublicationSchema>;

export const BolmaCategoryQuerySchema = z.object({
    carModelId: UuidSchema,
    carGenerationId: UuidSchema.optional(),
}).strict();
