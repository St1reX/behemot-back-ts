import { z } from 'zod';

export const AllegroTokenSchema = z.object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1),
    token_type: z.string().refine((value) => value.toLowerCase() === 'bearer'),
    expires_in: z.number().int().positive().max(86400),
});

export const AllegroOAuthErrorSchema = z.object({
    error: z.string(),
});

