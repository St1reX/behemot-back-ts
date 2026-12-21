import { z } from 'zod';
import { UuidSchema } from '../../../shared/schema/commonSchema';
import { ManagedListingUpdateSchema, MarketplaceListingDraftSettingsSchema } from '../../marketplaceIntegrations/offers/schemas/offersUpdate.schema';

export const PendingDraftCreationSchema = z.object({
    draftCreation: z.object({
        attemptId: UuidSchema,
        settings: MarketplaceListingDraftSettingsSchema,
        submissionStarted: z.boolean(),
        submittedSku: z.string().optional(),
    }),
});

export const PendingListingUpdateSchema = z.object({
    draftCreation: PendingDraftCreationSchema.shape.draftCreation.optional(),
    pendingUpdate: z.object({
        attemptId: UuidSchema.optional(), input: ManagedListingUpdateSchema,
        version: z.number().int(),
    }),
}).refine(({ draftCreation, pendingUpdate }) => draftCreation || Object.keys(pendingUpdate.input).length > 0);

// A malformed pending update still blocks a draft retry.
export function hasPendingListingUpdate(operation: unknown): boolean {
    return operation !== null && typeof operation === 'object' && 'pendingUpdate' in operation;
}
