import { Worker } from 'bullmq';
import { BULLMQ_PREFIX, BULLMQ_QUEUE_NAMES } from '../../../../config/bullmq';
import { createBullmqWorkerRedisConnectionOptions } from '../../../../config/redis';
import { appWinston } from '../../../../config/logger/appWinston';
import { ProductRepository } from '../../repositories/productRepository';
import { processProductListingSync } from './productListingSync.processor';
import type { ProductListingSyncJobData } from '../../types/product.types';

const productListingSyncQueueName = BULLMQ_QUEUE_NAMES.PRODUCT_LISTING_SYNC;

export function createProductListingSyncWorker() {
    const worker = new Worker<ProductListingSyncJobData>(
        productListingSyncQueueName,
        processProductListingSync,
        {
            connection: createBullmqWorkerRedisConnectionOptions(),
            prefix: BULLMQ_PREFIX,
            concurrency: 1,
        },
    );

    worker.on('failed', (job) => {
        if (!job) return;
        void job.getState().then((state) => {
            if (state === 'failed') {
                return ProductRepository.failListingUpdates([job.data.listingId], 'Zadanie aktualizacji oferty nie zostało zakończone.');
            }
        }).catch((error: unknown) => appWinston.error('Nie udało się zapisać końcowego stanu aktualizacji oferty.', error));
    });
    return { worker };
}
