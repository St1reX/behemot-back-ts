import { z } from 'zod';
import { AllegroConnectionSchema } from '../../../providers/allegro/allegroConnection.schema';

export const AllegroAuthorizationSchema = AllegroConnectionSchema.extend({
    integrationId: z.string().uuid().optional(),
}).strict();

export const AllegroCallbackSchema = z.object({
    state: z.string().regex(/^[a-f0-9]{64}$/),
    code: z.string().min(1).max(4096).optional(),
    error: z.string().max(255).optional(),
});
export const AllegroConfigurationSchema = AllegroAuthorizationSchema.omit({ integrationId: true }).extend({
    code: z.string().min(1).max(4096),
    redirectUri: z.string().url().max(2048),
}).strict();

export const AllegroUserSchema = z.object({
    id: z.string().min(1).max(255),
    login: z.string().min(1).max(255),
});

