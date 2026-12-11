import { MarketplaceIntegrationChannel } from '@prisma/client';
import { z } from 'zod';
import { UuidSchema } from '../../../../shared/schema/commonSchema';

export const MarketplaceChannelParamsSchema = z.object({
    channel: z.nativeEnum(MarketplaceIntegrationChannel),
});

const prestashopId = z.string().regex(/^[1-9]\d{0,15}$/, 'Podaj dodatni identyfikator PrestaShop.');

export const MarketplacePublicationDefaultsSchema = z.discriminatedUnion('channel', [
    z.object({ channel: z.literal('ALLEGRO'), defaults: z.object({
        shippingRateId: UuidSchema.nullish(),
        returnPolicyId: UuidSchema.nullish(),
    }).strict() }).strict(),
    z.object({ channel: z.literal('EMAG'), defaults: z.object({
        vatId: z.string().regex(/^\d{1,15}$/, 'Podaj numeryczny identyfikator stawki VAT eMAG.').nullish(),
        handlingTimeDays: z.number().int().min(0).max(255).nullish(),
    }).strict() }).strict(),
    z.object({ channel: z.literal('ERLI'), defaults: z.object({
        dispatchTimeDays: z.number().int().nonnegative().safe().nullish(),
    }).strict() }).strict(),
    z.object({ channel: z.literal('PRESTASHOP'), defaults: z.object({
        languageId: prestashopId.nullish(),
        categoryId: prestashopId.nullish(),
    }).strict() }).strict(),
]);
