import { Worker } from 'bullmq';
import { BULLMQ_PREFIX, BULLMQ_QUEUE_NAMES } from '../../../../config/bullmq';
import { createBullmqWorkerRedisConnectionOptions } from '../../../../config/redis';
import { appWinston } from '../../../../config/logger/appWinston';
import { ProductListingRepository } from '../../repositories/productListingRepository';
import { processProductListingCreation } from './productListingCreation.processor';
import type { ProductListingDraftJobData } from '../../types/product.types';

export function createProductListingCreationWorker() {
    const worker = new Worker<ProductListingDraftJobData>(BULLMQ_QUEUE_NAMES.PRODUCT_LISTING_CREATION, processProductListingCreation, {
        connection: createBullmqWorkerRedisConnectionOptions(),
        prefix: BULLMQ_PREFIX,
        concurrency: 1,
    });
    worker.on('failed', (job) => {
        if (!job) return;
        void job.getState().then((state) => {
            if (state === 'failed') {
                return ProductListingRepository.failListingDrafts([job.data], 'Zadanie tworzenia szkicu nie zostało zakończone.');
            }
        }).catch((error: unknown) => appWinston.error('Nie udało się zapisać końcowego stanu zadania szkicu.', error));
    });
    return { worker };
}
