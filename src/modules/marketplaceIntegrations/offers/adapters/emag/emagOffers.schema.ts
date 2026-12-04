import { z } from 'zod';
import { EmagResponseSchema } from '../../../providers/emag/emag.response';

export const EmagOffersQuerySchema = z.object({
    limit: z.number().int().min(1).max(100).default(100),
    offset: z.number().int().nonnegative().safe().default(0),
}).strict().refine(({ limit, offset }) => offset % limit === 0, {
    message: 'Offset ofert eMAG musi wskazywać początek strony.',
    path: ['offset'],
});

export const EmagOffersSchema = EmagResponseSchema.extend({
    results: z.array(z.object({
        id: z.number().int().min(1).max(4_294_967_295).transform(String),
        part_number: z.string().max(25).nullish(),
        part_number_key: z.string().nullish(),
        status: z.union([z.literal(0), z.literal(1), z.literal(2)]),
    })).max(100),
});
