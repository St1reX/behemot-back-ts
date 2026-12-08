import { setTimeout as delay } from 'node:timers/promises';
import type { ZodType, ZodTypeDef } from 'zod';
import { throwEmagError } from './emag.errors';
import { parseEmagResponse } from './emag.response';
import { withEmagReadRetry } from './emag.retry';

type RequestOptions = {
    retryRead?: boolean;
    throttle?: boolean;
};

export async function requestEmag<T extends { isError: boolean }>(
    baseUrl: string, username: string, password: string, path: string, body: object,
    schema: ZodType<T, ZodTypeDef, unknown>, options: RequestOptions = {},
) {
    const send = async () => {
        // eMAG allows three requests per second across non-order resources.
        if (options.throttle !== false) await delay(350);
        const response = await fetch(new URL(path, baseUrl), {
            method: 'POST',
            headers: {
                Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'User-Agent': 'Behemot/1.0',
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10_000),
            redirect: 'error',
        });
        return parseEmagResponse(response, schema);
    };

    if (options.retryRead) return withEmagReadRetry(send);
    try {
        return await send();
    } catch (error) {
        throwEmagError(error);
    }
}
