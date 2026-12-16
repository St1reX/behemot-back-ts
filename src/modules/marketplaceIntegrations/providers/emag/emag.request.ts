import { setTimeout as delay } from 'node:timers/promises';
import type { ZodType, ZodTypeDef } from 'zod';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { throwEmagError } from './emag.errors';
import { parseEmagResponse } from './emag.response';
import { withEmagReadRetry } from './emag.retry';

type RequestOptions = {
    retryRead?: boolean;
    retryRateLimit?: boolean;
    throttle?: boolean;
    includeErrorMessages?: boolean;
    signal?: AbortSignal;
};

export async function requestEmag<T extends { isError: boolean }>(
    baseUrl: string, username: string, password: string, path: string, body: object,
    schema: ZodType<T, ZodTypeDef, unknown>, options: RequestOptions = {},
) {
    const send = async () => {
        // eMAG allows three requests per second across non-order resources.
        if (options.throttle !== false) await delay(350, undefined, { signal: options.signal });
        const timeout = AbortSignal.timeout(10_000);
        const response = await fetch(new URL(path, baseUrl), {
            method: 'POST',
            headers: {
                Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'User-Agent': 'Behemot/1.0',
            },
            body: JSON.stringify(body),
            signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
            redirect: 'error',
        });
        return parseEmagResponse(response, schema, options.includeErrorMessages);
    };

    try {
        return options.retryRead ? await withEmagReadRetry(send, options.signal, options.retryRateLimit) : await send();
    } catch (error) {
        if (options.signal?.aborted) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 504, 'eMAG nie odpowiedział w wyznaczonym czasie.');
        }
        throwEmagError(error);
    }
}
