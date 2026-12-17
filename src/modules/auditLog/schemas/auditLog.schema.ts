import { OperationStatus } from '@prisma/client';
import { z } from 'zod';
import { IdParamsSchema } from '../../../shared/schema/commonSchema';
import { ENTITIES } from '../../../shared/constants/entities';
import { ACTIONS } from '../../../shared/constants/actions';
import { PaginatedListQuerySchema } from '../../../shared/schema/pagination.schema';

export const AuditLogQuerySchema = PaginatedListQuerySchema.extend({
    entityName: z.nativeEnum(ENTITIES)
        .refine((entity) => entity !== ENTITIES.AUDIT_LOG, 'Wybierz obszar objęty audytem.')
        .optional(),
    action: z.nativeEnum(ACTIONS).optional(),
    operationStatus: z.nativeEnum(OperationStatus).optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
}).refine((query) => !query.from || !query.to || new Date(query.from) <= new Date(query.to), {
    message: 'Początek zakresu nie może być późniejszy niż koniec.', path: ['to'],
});

export const AuditLogIdSchema = IdParamsSchema;
export type AuditLogQuery = z.infer<typeof AuditLogQuerySchema>;
