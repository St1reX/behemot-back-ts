import { inspect } from 'node:util';
import { Worker } from 'bullmq';
import { prisma } from './config/database';
import { appWinston } from './config/logger/appWinston';
import { createMarketplaceNightlySyncWorker } from './modules/marketplaceIntegrations/offerSync/jobs/nightlySync.worker';
import { createProductListingSyncWorker } from './modules/product/jobs/listingSync/productListingSync.worker';
import { createProductListingCreationWorker } from './modules/product/jobs/listingCreation/productListingCreation.worker';
import { setupGracefulShutdown } from './shared/utils/gracefulShutdown';

const workerResources: Array<{
    worker: Worker;
    closeQueue?: () => Promise<void>;
}> = [createProductListingSyncWorker(), createProductListingCreationWorker(), createMarketplaceNightlySyncWorker()];

for (const { worker } of workerResources) {
    worker.on('completed', (job) => {
        appWinston.info(`Job ${job.name} (${job.id}) completed`);
    });

    worker.on('failed', (job, error) => {
        const jobLabel = job ? `Job ${job.name} (${job.id})` : 'Job';
        appWinston.error(`[BullMQ ${worker.name}] ${jobLabel} failed: ${inspect(error)}`);
    });

    worker.on('error', (error) => {
        appWinston.error(`[BullMQ ${worker.name}] Worker error: ${inspect(error)}`);
    });
}

appWinston.info(`Started ${workerResources.length} BullMQ worker`);

setupGracefulShutdown({
    processName: 'BullMQ worker process',
    tasks: [
        {
            name: 'BullMQ workers',
            close: () => Promise.all(workerResources.map(({ worker }) => worker.close())),
        },
        { name: 'BullMQ queues', close: () => Promise.all(workerResources.map(({ closeQueue }) => closeQueue?.())) },
        { name: 'Prisma connection', close: () => prisma.$disconnect() },
    ],
});
