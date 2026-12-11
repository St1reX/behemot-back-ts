import { MarketplaceIntegrationChannel } from '@prisma/client';
import { z } from 'zod';
import { UuidSchema } from '../../../../shared/schema/commonSchema';

export const MarketplaceChannelParamsSchema = z.object({
    channel: z.nativeEnum(MarketplaceIntegrationChannel),
});

const prestashopId = z.string().regex(/^[1-9]\d{0,15}$/, 'Podaj dodatni identyfikator PrestaShop.');
export const EmagPublicationDefaultsSchema = z.object({
    vatId: z.string().regex(/^\d{1,15}$/, 'Podaj numeryczny identyfikator stawki VAT eMAG.').nullish(),
    handlingTimeDays: z.number().int().min(0).max(255).nullish(),
}).strict();

export const PrestashopPublicationDefaultsSchema = z.object({
    languageId: prestashopId.nullish(),
    categoryId: prestashopId.nullish(),
    taxRulesGroupId: prestashopId.nullish(),
}).strict();

const erliPeriod = z.number().int().nonnegative().safe();
const erliDispatchTime = z.object({ period: erliPeriod, unit: z.enum(['hour', 'day', 'month']) }).strict();
const erliPublicationDefaults = z.object({ dispatchTime: erliDispatchTime.nullish() });

export const ErliStoredPublicationDefaultsSchema = erliPublicationDefaults.extend({ dispatchTimeDays: erliPeriod.nullish() })
    .transform(({ dispatchTime, dispatchTimeDays }) => {
        const time = dispatchTime === undefined && dispatchTimeDays != null
            ? { period: dispatchTimeDays, unit: 'day' as const }
            : dispatchTime;
        return { channel: 'ERLI' as const, defaults: time == null ? {} : { dispatchTime: time } };
    });

export const MarketplacePublicationDefaultsSchema = z.discriminatedUnion('channel', [
    z.object({ channel: z.literal('ALLEGRO'), defaults: z.object({
        shippingRateId: UuidSchema.nullish(),
        returnPolicyId: UuidSchema.nullish(),
        impliedWarrantyId: UuidSchema.nullish(),
    }).strict() }).strict(),
    z.object({ channel: z.literal('EMAG'), defaults: EmagPublicationDefaultsSchema }).strict(),
    z.object({ channel: z.literal('ERLI'), defaults: erliPublicationDefaults.strict() }).strict(),
    z.object({ channel: z.literal('PRESTASHOP'), defaults: PrestashopPublicationDefaultsSchema }).strict(),
]);
