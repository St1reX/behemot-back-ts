import { DelayedError, Job, UnrecoverableError } from 'bullmq';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { MarketplaceOffersService } from '../../../marketplaceIntegrations/offers/services/offers.service';
import { loadOffersIntegration } from '../../../marketplaceIntegrations/providers/marketplaceConnection';
import { ProductListingUpdateSnapshotSchema } from '../../schemas/productListingSnapshot.schema';
import { ProductListingService } from '../../services/productListing.service';
import { ProductListingRepository } from '../../repositories/productListingRepository';
import { ProductRepository } from '../../repositories/productRepository';
import type { ProductListingSyncJobData } from '../../types/product.types';

export async function processProductListingSync(job: Job<ProductListingSyncJobData>, token?: string) {
    const { productId, listingId, integrationId, requestedByUserId, contentVersion } = job.data;
    try {
        const listing = await ProductListingRepository.findListingUpdate(productId, listingId);
        if (!listing || listing.syncStatus !== 'PENDING') return;
        const { pendingUpdate } = ProductListingUpdateSnapshotSchema.parse(listing.marketplaceSnapshot);
        if (pendingUpdate.contentVersion !== contentVersion || pendingUpdate.attemptId !== job.data.attemptId || listing.integrationId !== integrationId) return;
        const { content, ...input } = pendingUpdate.input;
        if (content || Object.keys(input).length) {
            await MarketplaceOffersService.updateListing(integrationId, listingId, requestedByUserId, input, {
                content,
                confirmation: job.data.confirmation,
                waitForConfirmation: async (confirmation, delayMs) => {
                    await job.updateData({ ...job.data, confirmation });
                    const interval = job.attemptsStarted > 20 ? Math.max(delayMs, 30_000) : delayMs;
                    await job.moveToDelayed(Date.now() + interval, token);
                    throw new DelayedError();
                },
            });
        }
        if (pendingUpdate.verifyDraft) {
            const product = await ProductRepository.findById(productId);
            const draft = product?.externalListings.find(({ id }) => id === listingId);
            if (!product || !draft?.externalId || draft.syncStatus !== 'PENDING') return;
            const current = ProductListingUpdateSnapshotSchema.safeParse(draft.marketplaceSnapshot).data?.pendingUpdate;
            if (current?.contentVersion !== contentVersion || current.attemptId !== job.data.attemptId) return;
            const connection = await loadOffersIntegration(integrationId, draft.integration.channel);
            const result = await ProductListingService.verifyListingDraft(product, draft, draft.externalId, connection);
            const previous = draft.marketplaceSnapshot;
            const { pendingUpdate: _confirmed, ...remaining } = previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {};
            const saved = await ProductListingRepository.saveDraftVerification(
                listingId, draft.externalId, draft.updatedAt, product.contentVersion, result.error ? remaining : result.snapshot, result.error, 'PENDING',
            );
            if (!saved.count) throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic zmienił się podczas weryfikacji.');
        } else {
            await ProductListingRepository.confirmListingUpdate(job.data);
        }
    } catch (error) {
        if (error instanceof DelayedError) throw error;
        const retryable = error instanceof AppError && (error.statusCode === 429 || (job.data.confirmation && error.statusCode >= 500));
        if (retryable && job.attemptsMade + 1 < (job.opts.attempts ?? 1)) throw error;
        const message = error instanceof AppError ? error.message : 'Nie udało się potwierdzić aktualizacji oferty.';
        await ProductListingRepository.failListingUpdates([job.data], message);
        throw new UnrecoverableError(message);
    }
}
