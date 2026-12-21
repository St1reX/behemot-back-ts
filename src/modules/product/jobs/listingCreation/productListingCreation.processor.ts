import { DelayedError, Job, UnrecoverableError } from 'bullmq';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { createAuditLog } from '../../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../../shared/constants/actions';
import { ENTITIES } from '../../../../shared/constants/entities';
import { MarketplaceAccountsService } from '../../../marketplaceIntegrations/accounts/accounts.service';
import { translateEmagContent } from '../../../marketplaceIntegrations/offers/adapters/emag/emagOfferTranslations';
import { buildMarketplaceConnectionContext, loadOffersIntegration } from '../../../marketplaceIntegrations/providers/marketplaceConnection';
import { expectedListingState } from '../../../marketplaceIntegrations/offers/services/managedListingState';
import { ProductListingRepository } from '../../repositories/productListingRepository';
import { ProductRepository } from '../../repositories/productRepository';
import { ProductListingService } from '../../services/productListing.service';
import { PendingDraftCreationSchema } from '../../schemas/pendingListingOperation.schema';
import type { ProductListingDraftJobData } from '../../types/product.types';

export async function processProductListingCreation(job: Job<ProductListingDraftJobData>, token?: string) {
    const { listingId, productId, fitmentId, settings, requestedByUserId } = job.data;
    const attemptId = job.data.attemptId ?? listingId;
    try {
        if (!await ProductListingRepository.isListingDraftActive(listingId, attemptId)) return;
        const product = await ProductRepository.findById(productId);
        const listing = product?.externalListings.find(({ id }) => id === listingId);
        if (!product || !listing) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Sprawdź dane produktu powiązanego ze szkicem.');
        if (listing.syncStatus !== 'PENDING') return;

        if (listing.fitments.length !== 1 || listing.fitments[0].productFitmentId !== fitmentId
            || !product.productFitments.some(({ id }) => id === fitmentId)) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono dopasowania szkicu.');
        }
        const { title, description, listingContentError, sku, ean, grossPrice, quantity, producer, weight, images, descriptionImages } =
            expectedListingState(product, listing);
        if (!title || !description || !grossPrice || Number(grossPrice) <= 0 || quantity === null || !producer || !images.length) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422,
                listingContentError ?? 'Uzupełnij tytuł, opis, cenę, stan, producenta i zdjęcia produktu.');
        }
        const { integration, adapter } = await loadOffersIntegration(settings.integrationId, listing.integration.channel);
        if (!adapter.createListingDraft) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Tworzenie szkiców tego kanału nie jest dostępne.');
        }
        const defaults = await MarketplaceAccountsService.getPublicationDefaults(integration.id);
        const market = integration.market === 'RO' || integration.market === 'HU' || integration.market === 'BG' ? integration.market : null;
        const operation = PendingDraftCreationSchema.safeParse((await ProductListingRepository.findPendingDraft(productId, listingId))?.pendingOperation);
        const submissionStarted = operation.success ? operation.data.draftCreation.submissionStarted : Boolean(job.data.submissionStarted);
        let emagTranslations = job.data.emagTranslations;
        if (listing.integration.channel === 'EMAG' && market && !emagTranslations?.[market]) {
            const translated = await translateEmagContent({ title, description }, 'pl', market.toLowerCase());
            emagTranslations = { ...emagTranslations, [market]: { title: translated.title ?? title, description: translated.description ?? description } };
        }
        const draft = await adapter.createListingDraft(buildMarketplaceConnectionContext(integration), {
            id: listingId, settings, defaults, title, description, sku, ean, producer, grossPrice, quantity,
            weight, images, descriptionImages, emagTranslations,
            submissionStarted,
            submissionAccepted: job.data.submissionAccepted,
            markSubmissionAccepted: () => job.updateData({ ...job.data, submissionAccepted: true }),
            waitForConfirmation: async (intervalMs, timeoutMs) => {
                const now = Date.now();
                const confirmationDeadline = job.data.confirmationDeadline ?? now + timeoutMs;
                if (now >= confirmationDeadline) return;
                if (!job.data.confirmationDeadline) await job.updateData({ ...job.data, confirmationDeadline });
                await job.moveToDelayed(Math.min(now + intervalMs, confirmationDeadline), token);
                throw new DelayedError();
            },
            submittedSku: operation.success ? operation.data.draftCreation.submittedSku : undefined,
            confirmMissingAllegroDraft: job.data.confirmMissingAllegroDraft,
            setSubmissionStarted: async (submissionStarted) => {
                const recorded = await ProductListingRepository.recordListingDraftSubmission(listingId, attemptId, settings, submissionStarted ? product.sku : null);
                if (!recorded.count) {
                    throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic, produkt lub integracja są już niedostępne.');
                }
                await job.updateData({ ...job.data, submissionStarted, confirmMissingAllegroDraft: false });
            },
        });
        if (!draft.error && (submissionStarted || job.data.attemptId)) {
            try {
                draft.error = await ProductListingService.verifyListingDraft(product, listing, draft.externalId, { integration, adapter });
            } catch (error) {
                draft.error = error instanceof AppError ? error.message : 'Nie udało się potwierdzić danych istniejącego szkicu.';
            }
        }
        await ProductListingRepository.saveListingDraft(listingId, attemptId, draft);
        await createAuditLog({
            userId: requestedByUserId, entityName: ENTITIES.PRODUCT, entityId: productId,
            action: ACTIONS.UPDATE, operationStatus: draft.error ? 'FAILED' : 'SUCCESS',
            dataBefore: null, dataAfter: { listingId, integrationId: integration.id, fitmentId, ...draft },
            comment: draft.error ?? `Utworzono szkic oferty ${integration.channel}.`,
        });
    } catch (error) {
        if (error instanceof DelayedError) throw error;
        const message = error instanceof AppError ? error.message : 'Nie udało się utworzyć szkicu oferty.';
        const retryable = !(error instanceof AppError) || error.statusCode === 429 || error.statusCode >= 500;
        if (!retryable || job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
            await ProductListingRepository.failListingDrafts([{ listingId, attemptId }], message);
            if (!retryable) throw new UnrecoverableError(message);
        }
        throw error;
    }
}
