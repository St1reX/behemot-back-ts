import { z } from 'zod';

export const NIGHTLY_SYNC_TIME_ZONE = 'Europe/Warsaw';

export const nightlySyncRowSchema = z.object({
    kind: z.enum(['legacy', 'conflict', 'category', 'error']),
    account: z.string(),
    externalId: z.string().optional(),
    productId: z.string().optional(),
    sku: z.string().optional(),
    field: z.string().optional(),
    before: z.string().nullable().optional(),
    after: z.string().nullable().optional(),
    message: z.string().optional(),
});

export type NightlySyncRow = z.infer<typeof nightlySyncRowSchema>;
export type NightlySyncJobData = {
    startedAt?: string;
    finishedAt?: string;
    pendingRecipients?: string[];
    notified?: boolean;
};
