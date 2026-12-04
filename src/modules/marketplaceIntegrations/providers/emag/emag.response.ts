import { z } from 'zod';
import type { ZodType, ZodTypeDef } from 'zod';
import { throwEmagResponseError } from './emag.errors';

export const EmagResponseSchema = z.object({
    isError: z.boolean(),
});

export async function parseEmagResponse<T extends { isError: boolean }>(response: Response, schema: ZodType<T, ZodTypeDef, unknown>): Promise<T> {
    if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throwEmagResponseError(response.status);
    }

    const data: unknown = await response.json();
    const result = EmagResponseSchema.parse(data);
    if (result.isError) throwEmagResponseError(response.status, result.isError);
    return schema.parse(data);
}
