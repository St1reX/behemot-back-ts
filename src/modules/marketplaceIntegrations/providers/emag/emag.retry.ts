import { setTimeout as delay } from 'node:timers/promises';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { throwEmagError } from './emag.errors';

export async function withEmagReadRetry<T>(operation: () => Promise<T>, signal?: AbortSignal, retryRateLimit = false): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await operation();
        } catch (error) {
            if (signal?.aborted) throw error;
            const retryable = !(error instanceof AppError)
                || (error.name === ErrorNames.EXTERNAL_SERVICE_ERROR && error.statusCode >= 500)
                || (retryRateLimit && error.statusCode === 429);
            if (!retryable || attempt >= 3) throwEmagError(error);
            await delay((attempt + 1) * 1000, undefined, { signal });
        }
    }
}
