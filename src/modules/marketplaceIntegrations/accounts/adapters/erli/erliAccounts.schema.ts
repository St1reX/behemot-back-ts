import { z } from 'zod';
import { ErliConnectionSchema } from '../../../providers/erli/erliConnection.schema';

export const ErliConfigurationSchema = z.object({
    baseUrl: ErliConnectionSchema.shape.baseUrl,
    token: ErliConnectionSchema.shape.apiKey,
}).strict();

export const ErliShopSchema = z.object({
    id: z.number().int().nonnegative().safe(),
    name: z.string().trim().min(1).max(64),
    active: z.boolean(),
    scopes: z.array(z.string().min(1)),
    markets: z.array(z.string().min(1)),
});
