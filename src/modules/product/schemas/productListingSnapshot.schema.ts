import { z } from 'zod';
import { UuidSchema } from '../../../shared/schema/commonSchema';
import { ManagedListingUpdateSchema, MarketplaceListingDraftSettingsSchema } from '../../marketplaceIntegrations/offers/schemas/offersUpdate.schema';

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

export const ProductListingUpdateSnapshotSchema = z.object({
    pendingUpdate: z.object({
        attemptId: UuidSchema.optional(), input: ManagedListingUpdateSchema,
        contentVersion: z.number().int(), verifyDraft: z.boolean().optional(),
    }).refine(({ input, verifyDraft }) => verifyDraft || Object.keys(input).length > 0),
});

// A malformed pending update still blocks a draft retry.
export function hasPendingListingUpdate(snapshot: unknown): boolean {
    return snapshot !== null && typeof snapshot === 'object' && 'pendingUpdate' in snapshot;
}
