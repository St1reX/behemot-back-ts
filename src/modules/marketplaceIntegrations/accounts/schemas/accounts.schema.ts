import { MarketplaceIntegrationChannel } from '@prisma/client';
import { z } from 'zod';
import { UuidSchema } from '../../../../shared/schema/commonSchema';

export const MarketplaceChannelParamsSchema = z.object({
    channel: z.nativeEnum(MarketplaceIntegrationChannel),
});

const prestashopId = z.string().regex(/^[1-9]\d{0,15}$/, 'Podaj dodatni identyfikator PrestaShop.');
const EmagPublicationDefaultsSchema = z.object({
    vatId: z.string().regex(/^\d{1,15}$/, 'Podaj numeryczny identyfikator stawki VAT eMAG.').nullish(),
    handlingTimeDays: z.number().int().min(0).max(255).nullish(),
}).strict();

const PrestashopPublicationDefaultsSchema = z.object({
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
        return { channel: MarketplaceIntegrationChannel.ERLI, defaults: time == null ? {} : { dispatchTime: time } };
    });

export const MarketplacePublicationDefaultsSchema = z.discriminatedUnion('channel', [
    z.object({ channel: z.literal(MarketplaceIntegrationChannel.ALLEGRO), defaults: z.object({
        shippingRateId: UuidSchema.nullish(),
        returnPolicyId: UuidSchema.nullish(),
        impliedWarrantyId: UuidSchema.nullish(),
        responsibleProducerId: UuidSchema.nullish(),
        safetyInformation: z.string().trim().min(1).max(5000).nullish(),
    }).strict() }).strict(),
    z.object({ channel: z.literal(MarketplaceIntegrationChannel.EMAG), defaults: EmagPublicationDefaultsSchema }).strict(),
    z.object({ channel: z.literal(MarketplaceIntegrationChannel.ERLI), defaults: erliPublicationDefaults.strict() }).strict(),
    z.object({ channel: z.literal(MarketplaceIntegrationChannel.PRESTASHOP), defaults: PrestashopPublicationDefaultsSchema }).strict(),
]);
