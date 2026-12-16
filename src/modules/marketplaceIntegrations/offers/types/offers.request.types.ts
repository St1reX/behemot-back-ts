import type { z } from 'zod';
import type { AllegroListingChangesSchema, AllegroParameterValueSchema, MarketplaceListingUpdateSchema } from '../schemas/offersUpdate.schema';
import type { MarketplaceListingCreationParametersQuerySchema, MarketplaceListingsMergeSchema } from '../schemas/offers.schema';

export type MarketplaceListingCreationParametersQuery = z.infer<typeof MarketplaceListingCreationParametersQuerySchema>;
export type MarketplaceListingsMerge = z.infer<typeof MarketplaceListingsMergeSchema>;
export type MarketplaceListingUpdate = z.infer<typeof MarketplaceListingUpdateSchema>;
export type ErliParameterUpdate = NonNullable<NonNullable<MarketplaceListingUpdate['erli']>['parameters']>;
export type EmagDocumentationUpdate = NonNullable<MarketplaceListingUpdate['emag']>;
export type AllegroParameterValue = z.infer<typeof AllegroParameterValueSchema>;
export type AllegroParameterChange = NonNullable<z.infer<typeof AllegroListingChangesSchema>['parameters']>[number];
