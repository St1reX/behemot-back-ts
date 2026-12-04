import { z } from 'zod';

export const ErliOffersQuerySchema = z.object({
    limit: z.number().int().min(1).max(200).default(200),
    offset: z.number().int().nonnegative().safe().default(0),
}).strict();

export const ErliOffersSchema = z.array(z.object({
    externalId: z.union([z.string().min(1).max(1023), z.number().finite()]).transform(String),
    marketplaceId: z.number().int().positive().safe(),
    sku: z.string().max(200).nullish(),
    slug: z.string(),
    status: z.enum(['active', 'inactive']).nullable(),
    archived: z.boolean().nullish(),
})).max(200);
