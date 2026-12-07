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

const imageUrl = z.string().url().refine((value) => /^https?:\/\//i.test(value));
const identifier = z.union([z.string(), z.number().finite()]).transform(String);
export const ErliOfferDetailsSchema = z.object({
    externalId: identifier,
    name: z.string(),
    sku: z.string().nullish(),
    ean: z.string().nullish(),
    price: z.number().int().nullable(),
    currency: z.enum(['PLN', 'EUR']),
    stock: z.number().int(),
    status: z.enum(['active', 'inactive']).nullable(),
    archived: z.boolean().nullish(),
    images: z.array(z.object({
        url: imageUrl,
        internalUrl: z.union([imageUrl, z.literal('')]).nullish(),
        originalExternalUrl: z.union([imageUrl, z.literal('')]).nullish(),
    })),
    description: z.object({ sections: z.array(z.object({
        items: z.array(z.discriminatedUnion('type', [
            z.object({ type: z.literal('TEXT'), content: z.string() }),
            z.object({ type: z.literal('IMAGE'), url: imageUrl }),
        ])),
    })) }).nullish(),
    externalDescription: z.string().nullish(),
    attributes: z.array(z.object({
        name: z.string(),
        values: z.union([z.array(z.union([z.string(), z.number()])), z.object({ from: z.number(), to: z.number() })]),
        unit: z.string().nullish(),
    })),
    categories: z.array(z.array(z.object({ id: identifier, name: z.string() }))),
    buyableProblems: z.array(z.string()),
    dispatchTime: z.object({ period: z.number(), unit: z.enum(['hour', 'day', 'month']).optional() }).nullish(),
});

export type ErliOfferDetails = z.infer<typeof ErliOfferDetailsSchema>;
