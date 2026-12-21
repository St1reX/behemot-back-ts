import { DelayedError, Job, UnrecoverableError } from 'bullmq';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { MarketplaceOffersService } from '../../../marketplaceIntegrations/offers/services/offers.service';
import { loadOffersIntegration } from '../../../marketplaceIntegrations/providers/marketplaceConnection';
import { PRODUCT_OPERATION_TIMEOUT_MS } from '../../constants/productOperations';
import { PendingListingUpdateSchema } from '../../schemas/pendingListingOperation.schema';
import { ProductListingService } from '../../services/productListing.service';
import { ProductListingRepository } from '../../repositories/productListingRepository';
import { ProductRepository } from '../../repositories/productRepository';
import type { ProductListingSyncJobData } from '../../types/product.types';

export async function processProductListingSync(job: Job<ProductListingSyncJobData>, token?: string) {
    const { productId, listingId, integrationId, requestedByUserId, contentVersion: version } = job.data;
    try {
        const listing = await ProductListingRepository.findListingUpdate(productId, listingId);
        if (!listing || listing.syncStatus !== 'PENDING') return;
        const { pendingUpdate, draftCreation } = PendingListingUpdateSchema.parse(listing.pendingOperation);
        if (pendingUpdate.version !== version || pendingUpdate.attemptId !== job.data.attemptId || listing.integrationId !== integrationId) return;
        const { content, ...input } = pendingUpdate.input;
        if (content || Object.keys(input).length) {
            await MarketplaceOffersService.updateListing(integrationId, listingId, requestedByUserId, input, {
                content,
                confirmation: job.data.confirmation,
                waitForConfirmation: async (confirmation, delayMs, timeoutMessage) => {
                    const now = Date.now();
                    const confirmationDeadline = job.data.confirmationDeadline ?? now + PRODUCT_OPERATION_TIMEOUT_MS;
                    if (now >= confirmationDeadline) {
                        throw new UnrecoverableError(timeoutMessage ?? 'Marketplace nie potwierdził aktualizacji oferty w wyznaczonym czasie.');
                    }
                    await job.updateData({ ...job.data, confirmation, confirmationDeadline });
                    const interval = job.attemptsStarted > 20 ? Math.max(delayMs, 30_000) : delayMs;
                    await job.moveToDelayed(Math.min(now + interval, confirmationDeadline), token);
                    throw new DelayedError();
                },
            });
        }
        if (draftCreation) {
            const product = await ProductRepository.findById(productId);
            const draft = product?.externalListings.find(({ id }) => id === listingId);
            if (!product || !draft?.externalId || draft.syncStatus !== 'PENDING') return;
            const current = PendingListingUpdateSchema.safeParse(draft.pendingOperation).data?.pendingUpdate;
            if (current?.version !== version || current.attemptId !== job.data.attemptId) return;
            const connection = await loadOffersIntegration(integrationId, draft.integration.channel);
            const categoryId = input.allegro?.categoryId ?? input.categoryId;
            if (categoryId) draftCreation.settings.categoryId = categoryId;
            const remaining = { draftCreation };
            const error = await ProductListingService.verifyListingDraft(product, { ...draft, pendingOperation: remaining }, draft.externalId, connection);
            const saved = await ProductListingRepository.saveDraftVerification(
                listingId, draft.externalId, draft.updatedAt, product.version, error, remaining,
            );
            if (!saved.count) throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic zmienił się podczas weryfikacji.');
        } else {
            await ProductListingRepository.confirmListingUpdate(job.data);
        }
    } catch (error) {
        if (error instanceof DelayedError) throw error;
        const retryable = (!job.data.confirmationDeadline || Date.now() < job.data.confirmationDeadline)
            && error instanceof AppError && (error.statusCode === 429 || (job.data.confirmation && error.statusCode >= 500));
        if (retryable && job.attemptsMade + 1 < (job.opts.attempts ?? 1)) throw error;
        const message = error instanceof AppError || error instanceof UnrecoverableError ? error.message : 'Nie udało się potwierdzić aktualizacji oferty.';
        await ProductListingRepository.failListingUpdates([job.data], message);
        throw new UnrecoverableError(message);
    }
}
