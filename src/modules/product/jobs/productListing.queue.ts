import { Queue } from 'bullmq';
import { setTimeout as delay } from 'node:timers/promises';
import { BULLMQ_DEFAULT_JOB_OPTIONS, BULLMQ_PREFIX, BULLMQ_QUEUE_NAMES, registerBullmqQueue } from '../../../config/bullmq';
import { createBullmqQueueRedisConnectionOptions } from '../../../config/redis';
import { appWinston } from '../../../config/logger/appWinston';
import type { ProductListingDraftJobData, ProductListingSyncJobData } from '../types/product.types';

function createListingQueueProvider<T>(name: string) {
    let queue: Queue<T> | undefined;
    return async () => {
        if (!queue) {
            queue = new Queue<T>(name, {
                connection: { ...createBullmqQueueRedisConnectionOptions(), enableOfflineQueue: false, commandTimeout: 5000 },
                prefix: BULLMQ_PREFIX,
                defaultJobOptions: BULLMQ_DEFAULT_JOB_OPTIONS,
            });
            queue.on('error', (error) => appWinston.error(`Błąd kolejki ${name}.`, error));
            registerBullmqQueue(queue);
        }
        const deadline = new AbortController();
        try {
            await Promise.race([
                queue.waitUntilReady(),
                delay(5000, undefined, { signal: deadline.signal, ref: false }).then(() => {
                    throw new Error(`Kolejka ${name} nie odpowiedziała w wyznaczonym czasie.`);
                }),
            ]);
        } finally {
            deadline.abort();
        }
        return queue;
    };
}

const getListingCreationQueue = createListingQueueProvider<ProductListingDraftJobData>(BULLMQ_QUEUE_NAMES.PRODUCT_LISTING_CREATION);
const getListingSyncQueue = createListingQueueProvider<ProductListingSyncJobData>(BULLMQ_QUEUE_NAMES.PRODUCT_LISTING_SYNC);

export async function enqueueProductListingUpdates(updates: ProductListingSyncJobData[]) {
    const queue = await getListingSyncQueue();
    await queue.addBulk(updates.map((data) => ({ name: 'update-listing', data })));
}

export async function enqueueProductListingDrafts(drafts: ProductListingDraftJobData[]) {
    const creationQueue = await getListingCreationQueue();
    return creationQueue.addBulk(drafts.map((data) => ({ name: 'create-draft', data, opts: { jobId: data.attemptId ?? data.listingId } })));
}

export async function getInitialProductListingDraftJobData(listingId: string) {
    return (await (await getListingCreationQueue()).getJob(listingId))?.data;
}

export async function getProductListingDraftJobState(attemptId: string) {
    const creationQueue = await getListingCreationQueue();
    return creationQueue.getJobState(attemptId);
}
