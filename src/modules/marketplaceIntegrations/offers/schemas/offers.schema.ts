import { z } from 'zod';
import { UuidSchema } from '../../../../shared/schema/commonSchema';

export const MarketplaceListingParamsSchema = z.object({
    id: UuidSchema,
    listingId: UuidSchema,
});
