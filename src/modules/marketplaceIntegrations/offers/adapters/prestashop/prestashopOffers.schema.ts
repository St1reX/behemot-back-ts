import { z } from 'zod';

export const PrestashopOffersQuerySchema = z.object({
    limit: z.number().int().min(1).max(200).default(200),
    offset: z.number().int().nonnegative().safe().default(0),
}).strict();

const identifierSchema = z.union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive().safe()]).transform(String);
const booleanSchema = z.union([z.boolean(), z.literal('0'), z.literal('1'), z.literal(0), z.literal(1)])
    .transform((value) => value === true || value === '1' || value === 1);

export const PrestashopOffersSchema = z.union([
    z.object({
        products: z.array(z.object({
            id: identifierSchema,
            reference: z.string().max(64).nullish(),
            active: booleanSchema,
            state: booleanSchema,
        })).max(200),
    }),
    // The Webservice JSON renderer returns [] when a collection has no results.
    z.array(z.never()).length(0).transform(() => ({ products: [] })),
]);
