import { z } from 'zod';
import { UuidSchema } from '../../../shared/schema/commonSchema';

export const ProductImportRequestSchema = z.object({
    confirmed: z.literal(true),
}).strict();

export const OptimaReportParamsSchema = z.object({ importId: UuidSchema });
