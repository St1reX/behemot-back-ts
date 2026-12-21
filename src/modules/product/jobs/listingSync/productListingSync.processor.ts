import { DelayedError, Job, UnrecoverableError } from 'bullmq';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { MarketplaceOffersService } from '../../../marketplaceIntegrations/offers/offers.service';
import { loadOffersIntegration } from '../../../marketplaceIntegrations/providers/marketplaceConnection';
import { ProductService } from '../../product.service';
import { ProductRepository } from '../../repositories/productRepository';
import type { ProductListingSyncJobData } from '../../types/product.types';

export async function processProductListingSync(job: Job<ProductListingSyncJobData>, token?: string) {
    const { productId, listingId, integrationId, requestedByUserId, input, contentVersion } = job.data;
    try {
        const listing = await ProductRepository.findListingUpdate(productId, listingId);
        if (!listing || listing.syncStatus !== 'PENDING') return;
        await MarketplaceOffersService.updateListing(integrationId, listingId, requestedByUserId, input, {
            confirmation: job.data.confirmation,
            waitForConfirmation: async (confirmation, delayMs) => {
                await job.updateData({ ...job.data, confirmation });
                const interval = job.attemptsStarted > 20 ? Math.max(delayMs, 30_000) : delayMs;
                await job.moveToDelayed(Date.now() + interval, token);
                throw new DelayedError();
            },
        });
        if (job.data.verifyDraft) {
            const product = await ProductRepository.findById(productId);
            const draft = product?.externalListings.find(({ id }) => id === listingId);
            if (!product || !draft?.externalId || draft.syncStatus !== 'PENDING') return;
            const connection = await loadOffersIntegration(integrationId, draft.channel);
            const result = await ProductService.verifyListingDraft(product, draft, draft.externalId, connection);
            const previous = draft.marketplaceSnapshot;
            const { pendingUpdate: _confirmed, ...remaining } = previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {};
            const saved = await ProductRepository.saveDraftVerification(
                listingId, draft.externalId, draft.updatedAt, product.contentVersion, result.error ? remaining : result.snapshot, result.error, 'PENDING',
            );
            if (!saved.count) throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic zmienił się podczas weryfikacji.');
        } else {
            await ProductRepository.confirmListingUpdate(listingId, contentVersion);
        }
    } catch (error) {
        if (error instanceof DelayedError) throw error;
        const retryable = error instanceof AppError && (error.statusCode === 429 || (job.data.confirmation && error.statusCode >= 500));
        if (retryable && job.attemptsMade + 1 < (job.opts.attempts ?? 1)) throw error;
        const message = error instanceof AppError ? error.message : 'Nie udało się potwierdzić aktualizacji oferty.';
        await ProductRepository.failListingUpdates([listingId], message);
        throw new UnrecoverableError(message);
    }
}
