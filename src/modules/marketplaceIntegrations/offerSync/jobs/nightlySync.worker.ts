import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Job, Queue, Worker } from 'bullmq';
import { BULLMQ_DEFAULT_JOB_OPTIONS, BULLMQ_PREFIX, BULLMQ_QUEUE_NAMES } from '../../../../config/bullmq';
import { env } from '../../../../config/env';
import { appWinston } from '../../../../config/logger/appWinston';
import { createBullmqQueueRedisConnectionOptions, createBullmqWorkerRedisConnectionOptions } from '../../../../config/redis';
import { MailingService } from '../../../mailing/mailing.service';
import { MarketplaceNightlySyncService } from '../services/nightlySync.service';
import { buildMarketplaceNightlySyncReport } from '../report/nightlySync.report';
import { MarketplaceNightlySyncRepository } from '../repositories/nightlySync.repository';
import { NIGHTLY_SYNC_TIME_ZONE, type NightlySyncJobData } from '../types/nightlySync.types';

const queueName = BULLMQ_QUEUE_NAMES.MARKETPLACE_NIGHTLY_SYNC;

async function processNightlySync(job: Job<NightlySyncJobData>) {
    if (!job.id) throw new Error('Nightly sync job has no ID');
    const runId = job.id;
    const startedAt = new Date(job.data.startedAt ?? job.processedOn ?? job.timestamp);
    if (!job.data.startedAt) await job.updateData({ ...job.data, startedAt: startedAt.toISOString() });
    let { finishedAt } = job.data;
    if (!finishedAt) {
        try {
            await MarketplaceNightlySyncService.synchronize(runId);
        } catch (error) {
            if (job.attemptsMade + 1 < (job.opts.attempts ?? 1)) throw error;
            appWinston.error('Nightly marketplace synchronization stopped before completion', error);
            await MarketplaceNightlySyncRepository.record(runId, [{
                kind: 'error', account: 'Behemot', field: 'Przebieg synchronizacji',
                message: 'Synchronizacja nie zakończyła się prawidłowo. Raport obejmuje dotychczasowe wyniki.',
            }]);
        }
        finishedAt = new Date().toISOString();
        await job.updateData({ ...job.data, finishedAt });
    }

    if (job.data.notified) return;
    const rows = await MarketplaceNightlySyncRepository.reportRows(runId);
    if (!rows.length) {
        appWinston.info('Nightly marketplace synchronization found no changes or errors');
        return;
    }
    const to = job.data.pendingRecipients ?? env.MARKETPLACE_SYNC_REPORT_EMAILS;
    if (!to.length) {
        appWinston.warn(`Nightly marketplace synchronization recorded ${rows.length} results. MARKETPLACE_SYNC_REPORT_EMAILS is empty.`);
        return;
    }

    const date = startedAt.toLocaleDateString('sv-SE', { timeZone: NIGHTLY_SYNC_TIME_ZONE });
    const report = await buildMarketplaceNightlySyncReport(rows, startedAt, new Date(finishedAt));
    const { legacy, conflict, category, error } = report.counts;
    const reportFilename = `behemot-marketplace-${date}.xlsx`;
    const delivery = await MailingService.sendMail({
        to,
        subject: `Behemot · Nocna synchronizacja · ${date}`,
        messageId: `<${createHash('sha256').update(runId).digest('hex')}@behemot>`,
        template: 'marketplace-nightly-sync',
        previewText: `Informacje o ofertach legacy: ${legacy}, konflikty: ${conflict}, zmiany kategorii: ${category}, błędy: ${error}.`,
        text: [
            `Nocna synchronizacja marketplace · ${date}`, '',
            `Informacje o ofertach legacy: ${legacy}`, `Konflikty: ${conflict}`,
            `Zmiany kategorii: ${category}`, `Błędy: ${error}`, '',
            `Szczegóły w załączniku ${reportFilename}.`,
        ].join('\n'),
        context: { ...report.counts, date, reportFilename },
        attachments: [{
            filename: reportFilename,
            content: report.content,
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }],
    });
    const rejected = new Set((delivery.rejected ?? []).map((address: string) => address.toLowerCase()));
    const pendingRecipients = to.filter((address) => rejected.has(address.toLowerCase()));
    await job.updateData({ ...job.data, pendingRecipients, notified: pendingRecipients.length === 0 });
    if (pendingRecipients.length) throw new Error('SMTP rejected one or more marketplace report recipients');
}

export function createMarketplaceNightlySyncWorker() {
    const queue = new Queue<NightlySyncJobData>(queueName, {
        connection: createBullmqQueueRedisConnectionOptions(),
        prefix: BULLMQ_PREFIX,
    });
    queue.on('error', (error) => appWinston.error('Nightly marketplace queue error', error));
    const worker = new Worker<NightlySyncJobData>(queueName, processNightlySync, {
        connection: createBullmqWorkerRedisConnectionOptions(),
        prefix: BULLMQ_PREFIX,
        concurrency: 1,
    });
    const registration = new AbortController();
    const schedule = (async () => {
        while (!registration.signal.aborted) {
            try {
                await queue.setGlobalConcurrency(1);
                await queue.upsertJobScheduler(queueName, { pattern: '0 3 * * *', tz: NIGHTLY_SYNC_TIME_ZONE }, {
                    name: queueName, data: {},
                    opts: { ...BULLMQ_DEFAULT_JOB_OPTIONS, attempts: 4, backoff: { type: 'exponential', delay: 60_000 } },
                });
                appWinston.info('Nightly marketplace synchronization scheduled at 03:00 Europe/Warsaw');
                return;
            } catch (error) {
                if (registration.signal.aborted) return;
                appWinston.error('Could not register the nightly marketplace schedule', error);
                await delay(30_000, undefined, { signal: registration.signal, ref: false }).catch(() => undefined);
            }
        }
    })();
    return {
        worker,
        closeQueue: async () => {
            registration.abort();
            await queue.close();
            await schedule;
        },
    };
}
