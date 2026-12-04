import { z } from 'zod';

export const AllegroOffersQuerySchema = z.object({
    limit: z.number().int().min(1).max(1000).default(1000),
    offset: z.number().int().min(0).max(9_999_999).default(0),
}).strict().refine(({ limit, offset }) => offset + limit <= 10_000_000, {
    message: 'Suma offset i limit nie może przekraczać 10 000 000.',
    path: ['offset'],
});

export const AllegroOffersSchema = z.object({
    offers: z.array(z.object({
        id: z.string().min(1).max(255),
        publication: z.object({
            status: z.enum(['INACTIVE', 'ACTIVATING', 'ACTIVE', 'ENDED']),
        }),
        external: z.object({
            id: z.string().max(100).nullish(),
        }).nullish(),
    })).max(1000),
    count: z.number().int().min(0).max(1000),
    totalCount: z.number().int().nonnegative(),
}).refine(({ offers, count }) => offers.length === count, {
    message: 'Liczba ofert nie zgadza się z zawartością odpowiedzi Allegro.',
    path: ['count'],
});
