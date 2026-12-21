import type { z } from 'zod';
import type { ManagedListingUpdateSchema, AllegroListingChangesSchema, AllegroParameterValueSchema, MarketplaceListingDraftSettingsSchema, MarketplaceListingUpdateSchema } from '../schemas/offersUpdate.schema';
import type { MarketplaceListingCreationParametersQuerySchema, MarketplaceListingsMergeSchema } from '../schemas/offers.schema';

export type MarketplaceListingCreationParametersQuery = z.infer<typeof MarketplaceListingCreationParametersQuerySchema>;
export type MarketplaceListingsMerge = z.infer<typeof MarketplaceListingsMergeSchema>;
export type ManagedListingUpdate = z.infer<typeof ManagedListingUpdateSchema>;
export type MarketplaceListingUpdate = z.infer<typeof MarketplaceListingUpdateSchema>;
export type MarketplaceListingDraftSettings = z.infer<typeof MarketplaceListingDraftSettingsSchema>;
export type ErliParameterUpdate = NonNullable<NonNullable<MarketplaceListingUpdate['erli']>['parameters']>;
export type EmagDocumentationUpdate = NonNullable<MarketplaceListingUpdate['emag']>;
export type AllegroParameterValue = z.infer<typeof AllegroParameterValueSchema>;
export type AllegroParameterChange = NonNullable<z.infer<typeof AllegroListingChangesSchema>['parameters']>[number];
