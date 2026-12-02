import { randomUUID } from 'node:crypto';
import { redisClient } from '../../../config/redis';
import { appWinston } from '../../../config/logger/appWinston';
import { AppError, ErrorNames } from '../../../errors/errorHandler';

// Keep the existing key: Bolma and Optima both modify imported products.
const IMPORT_LOCK_KEY = 'behemot:imports:bolma:products';
const IMPORT_LOCK_TTL_MS = 120_000;

export async function withProductImportLock<T>(isDisconnected: () => boolean,
    run: (importId: string, ensureActive: () => Promise<void>) => Promise<T>): Promise<T> {
    const token = randomUUID();
    const acquired = await redisClient.set(IMPORT_LOCK_KEY, token, 'PX', IMPORT_LOCK_TTL_MS, 'NX');
    if (!acquired) throw new AppError(ErrorNames.CONFLICT, 409, 'Synchronizacja katalogu już trwa. Poczekaj na jej zakończenie.');

    let lockLost = false;
    const heartbeat = setInterval(() => {
        void redisClient.eval(
            'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end',
            1, IMPORT_LOCK_KEY, token, IMPORT_LOCK_TTL_MS,
        ).then((renewed) => { if (renewed !== 1) lockLost = true; }).catch(() => { lockLost = true; });
    }, 30_000);
    heartbeat.unref();
    const ensureActive = async () => {
        if (isDisconnected()) throw new Error('Utracono połączenie z przeglądarką. Przerwano synchronizację. Zatwierdzone zapisy pozostają w bazie.');
        if (lockLost || await redisClient.get(IMPORT_LOCK_KEY) !== token) {
            throw new Error('Utracono blokadę importu. Przerwano synchronizację. Zatwierdzone zapisy pozostają w bazie.');
        }
    };
    try {
        return await run(token, ensureActive);
    } finally {
        clearInterval(heartbeat);
        try {
            await redisClient.eval('if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
                1, IMPORT_LOCK_KEY, token);
        } catch (error) {
            appWinston.error(`Could not release import lock: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}
