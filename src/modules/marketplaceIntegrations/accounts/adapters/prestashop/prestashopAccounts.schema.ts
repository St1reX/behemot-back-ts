import { z } from 'zod';

const identifierSchema = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative().safe()]).transform(String);
const booleanSchema = z.union([z.boolean(), z.literal('0'), z.literal('1'), z.literal(0), z.literal(1)])
    .transform((value) => value === true || value === '1' || value === 1);

export const PrestashopShopsSchema = z.object({
    shops: z.array(z.object({
        id: identifierSchema,
        name: z.string().trim().min(1).max(64),
        active: booleanSchema,
        id_shop_group: identifierSchema,
    })).min(1),
});

export const PrestashopTaxRuleGroupsSchema = z.union([
    z.object({ tax_rule_groups: z.array(z.object({
        id: identifierSchema.pipe(z.string().regex(/^[1-9]\d{0,15}$/)),
        name: z.string().trim().min(1),
    })) }),
    z.tuple([]).transform(() => ({ tax_rule_groups: [] })),
]);
