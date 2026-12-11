import { z } from 'zod';
import { requestEmag } from './emag.request';
import { EmagResponseSchema } from './emag.response';

const EmagVatRatesSchema = EmagResponseSchema.extend({
    results: z.array(z.object({
        vat_id: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]).transform(String),
        vat_rate: z.union([z.number().finite(), z.string().regex(/^-?\d+(\.\d+)?$/)]).transform(String)
            .refine((value) => Number(value) >= 0 && Number(value) <= 1, 'Nieprawidłowa ułamkowa stawka VAT eMAG.'),
    })),
});

export async function getEmagVatRates(baseUrl: string, username: string, password: string, signal?: AbortSignal) {
    const { results } = await requestEmag(baseUrl, username, password, 'vat/read', {}, EmagVatRatesSchema, { retryRead: true, signal });
    return results;
}
