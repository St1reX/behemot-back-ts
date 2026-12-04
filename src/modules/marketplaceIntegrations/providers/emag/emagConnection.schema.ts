import { z } from 'zod';
import { ApiBaseUrlSchema } from '../schemas/apiBaseUrl.schema';

export const EmagConnectionSchema = z.object({
    baseUrl: ApiBaseUrlSchema,
    market: z.enum(['RO', 'BG', 'HU']),
    username: z.string().trim().email('Podaj prawidłowy adres e-mail konta eMAG.').max(255),
    password: z.string().min(1, 'Podaj hasło konta eMAG.').max(4096),
}).strict();
