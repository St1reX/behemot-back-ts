import { createHash } from 'node:crypto';

const emagMaxDraftId = 16_777_215;

export function getEmagDraftId(listingId: string) {
    // Keep the numeric ID stable so we can recover a draft after an interrupted request.
    const hashPrefix = createHash('sha256').update(listingId).digest().readUIntBE(0, 3);
    return (hashPrefix % emagMaxDraftId) + 1;
}

export function normalizeEmagPartNumber(sku: string) {
    return sku.replace(/[\s,;]/g, '');
}
