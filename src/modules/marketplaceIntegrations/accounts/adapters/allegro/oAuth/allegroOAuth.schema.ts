import { z } from 'zod';
import { AllegroAuthorizationSchema } from '../allegroAccounts.schema';

export const AllegroOAuthStateSchema = AllegroAuthorizationSchema.extend({
    redirectUri: z.string().url().max(2048),
    sessionHash: z.string(),
    userId: z.string(),
});

