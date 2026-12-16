import { z } from 'zod';
import { IdParamsSchema } from '../../../shared/schema/commonSchema';

export const WarehouseIdSchema = IdParamsSchema;

export const CreateWarehouseSchema = z.object({
    name: z.string().min(1).max(100),
});

export type CreateWarehouseDTO = z.infer<typeof CreateWarehouseSchema>;

export const UpdateWarehouseSchema = CreateWarehouseSchema;

export type UpdateWarehouseDTO = z.infer<typeof UpdateWarehouseSchema>;
