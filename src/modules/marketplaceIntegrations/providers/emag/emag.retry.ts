import { setTimeout as delay } from 'node:timers/promises';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { throwEmagError } from './emag.errors';

export async function withEmagReadRetry<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await operation();
        } catch (error) {
            const retryable = !(error instanceof AppError)
                || (error.name === ErrorNames.EXTERNAL_SERVICE_ERROR && error.statusCode >= 500);
            if (!retryable || attempt >= 3) throwEmagError(error);
            await delay((attempt + 1) * 1000);
        }
    }
}
