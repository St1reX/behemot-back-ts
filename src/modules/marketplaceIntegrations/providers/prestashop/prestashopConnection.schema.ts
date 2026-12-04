import { z } from 'zod';
import { ApiBaseUrlSchema } from '../schemas/apiBaseUrl.schema';

export const PrestashopConnectionSchema = z.object({
    baseUrl: ApiBaseUrlSchema.transform((value) => {
        const url = new URL(value);
        const path = url.pathname.replace(/\/+$/, '');
        url.pathname = path.endsWith('/api') ? `${path}/` : `${path}/api/`;
        return url.toString();
    }),
    apiKey: z.string().trim().min(1, 'Podaj klucz API PrestaShop.').max(128)
        .regex(/^[a-z0-9]+$/i, 'Klucz API może zawierać wyłącznie litery i cyfry.'),
}).strict();
