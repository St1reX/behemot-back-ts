import { z } from 'zod';
import { UuidSchema } from '../../../../shared/schema/commonSchema';

export const MarketplaceListingParamsSchema = z.object({
    id: UuidSchema,
    listingId: UuidSchema,
});

export const MarketplaceListingPublicationSchema = z.object({
    status: z.enum(['ACTIVE', 'ENDED']),
}).strict();

export const MarketplacePublicationQuerySchema = z.object({
    operationId: z.string().trim().min(1).max(255).optional(),
}).strict();
