import { Queue } from 'bullmq';
import { setTimeout as delay } from 'node:timers/promises';
import { BULLMQ_DEFAULT_JOB_OPTIONS, BULLMQ_PREFIX, BULLMQ_QUEUE_NAMES, registerBullmqQueue } from '../../../../config/bullmq';
import { createBullmqQueueRedisConnectionOptions } from '../../../../config/redis';
import { appWinston } from '../../../../config/logger/appWinston';
import type { ProductListingDraftJobData } from '../../types/product.types';

let queue: Queue<ProductListingDraftJobData> | undefined;

export async function enqueueProductListingDrafts(drafts: ProductListingDraftJobData[]) {
    if (!queue) {
        queue = new Queue<ProductListingDraftJobData>(BULLMQ_QUEUE_NAMES.PRODUCT_LISTING_CREATION, {
            connection: { ...createBullmqQueueRedisConnectionOptions(), enableOfflineQueue: false, commandTimeout: 5000 },
            prefix: BULLMQ_PREFIX,
            defaultJobOptions: BULLMQ_DEFAULT_JOB_OPTIONS,
        });
        queue.on('error', (error) => appWinston.error('Błąd kolejki tworzenia szkiców.', error));
        registerBullmqQueue(queue);
    }
    const deadline = new AbortController();
    try {
        await Promise.race([
            queue.waitUntilReady(),
            delay(5000, undefined, { signal: deadline.signal, ref: false }).then(() => {
                throw new Error('Kolejka tworzenia szkiców nie odpowiedziała w wyznaczonym czasie.');
            }),
        ]);
    } finally {
        deadline.abort();
    }
    return queue.addBulk(drafts.map((data) => ({ name: 'create-draft', data, opts: { jobId: data.listingId } })));
}
