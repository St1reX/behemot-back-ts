import type { z } from 'zod';
import type { AllegroListingChangesSchema, AllegroParameterValueSchema, MarketplaceListingUpdateSchema } from '../schemas/offersUpdate.schema';

export type MarketplaceListingUpdate = z.infer<typeof MarketplaceListingUpdateSchema>;
export type ErliParameterUpdate = NonNullable<NonNullable<MarketplaceListingUpdate['erli']>['parameters']>;
export type EmagDocumentationUpdate = NonNullable<MarketplaceListingUpdate['emag']>;
export type AllegroParameterValue = z.infer<typeof AllegroParameterValueSchema>;
export type AllegroParameterChange = NonNullable<z.infer<typeof AllegroListingChangesSchema>['parameters']>[number];
