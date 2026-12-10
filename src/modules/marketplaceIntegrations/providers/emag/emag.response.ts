import { z } from 'zod';
import type { ZodType, ZodTypeDef } from 'zod';
import { throwEmagResponseError } from './emag.errors';

export const EmagResponseSchema = z.object({
    isError: z.boolean(),
});

const EmagErrorMessagesSchema = z.object({
    message: z.string().optional(),
    messages: z.array(z.string()).optional(),
});

function getEmagErrorMessage(data: unknown) {
    const parsed = EmagErrorMessagesSchema.safeParse(data);
    if (!parsed.success) return undefined;
    const messages = parsed.data.messages?.length ? parsed.data.messages : [parsed.data.message ?? ''];
    return messages.slice(0, 3).join(' ').replace(/\s+/g, ' ').trim().slice(0, 500) || undefined;
}

export async function parseEmagResponse<T extends { isError: boolean }>(
    response: Response, schema: ZodType<T, ZodTypeDef, unknown>, includeErrorMessages = false,
): Promise<T> {
    if (!response.ok) {
        if (includeErrorMessages && (response.status === 400 || response.status === 422)) {
            const data: unknown = await response.json().catch(() => undefined);
            throwEmagResponseError(response.status, false, getEmagErrorMessage(data));
        }
        await response.body?.cancel().catch(() => undefined);
        throwEmagResponseError(response.status);
    }

    const data: unknown = await response.json();
    const result = EmagResponseSchema.parse(data);
    if (result.isError) {
        throwEmagResponseError(response.status, true, includeErrorMessages ? getEmagErrorMessage(data) : undefined);
    }
    return schema.parse(data);
}
