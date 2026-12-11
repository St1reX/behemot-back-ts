import type { z } from 'zod';
import type { MarketplacePublicationDefaultsSchema } from '../schemas/accounts.schema';

export type MarketplacePublicationDefaultsUpdate = z.infer<typeof MarketplacePublicationDefaultsSchema>;
