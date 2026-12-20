import { createServer } from 'http';
import { promisify } from 'node:util';
import app, { configureApp } from './app';
import { appWinston } from './config/logger/appWinston';
import { closeBullmqQueues } from './config/bullmq';
import { prisma } from './config/database';
import { apiPort, apiUrl } from './config/env';
import { redisClient } from './config/redis';
import { setupGracefulShutdown } from './shared/utils/gracefulShutdown';
import { closeBolmaDatabasePool } from './modules/bolma/config/database';
import { closeOptimaDatabasePool } from './modules/imports/config/optima.database';

async function startServer() {
    await configureApp();

    const httpServer = createServer(app);

    httpServer.listen(apiPort, () => {
        appWinston.info(`Server running on port ${apiPort}`);
        appWinston.info(`API address: ${apiUrl}:${apiPort}`);
    });

    setupGracefulShutdown({
        processName: 'API server',
        tasks: [
            { name: 'HTTP server', close: promisify(httpServer.close.bind(httpServer)) },
            { name: 'BullMQ queues', close: closeBullmqQueues },
            { name: 'session Redis connection', close: () => redisClient.quit() },
            { name: 'Prisma connection', close: () => prisma.$disconnect() },
            { name: 'Bolma MySQL pool', close: closeBolmaDatabasePool },
            { name: 'Optima SQL Server pool', close: closeOptimaDatabasePool },
        ],
    });
}

startServer().catch((error) => {
    appWinston.error('Error while starting server', error);
    process.exitCode = 1;
});
