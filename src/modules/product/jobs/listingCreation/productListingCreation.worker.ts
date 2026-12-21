import { DelayedError, Job, UnrecoverableError, Worker } from 'bullmq';
import { BULLMQ_PREFIX, BULLMQ_QUEUE_NAMES } from '../../../../config/bullmq';
import { createBullmqWorkerRedisConnectionOptions } from '../../../../config/redis';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { appWinston } from '../../../../config/logger/appWinston';
import { createAuditLog } from '../../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../../shared/constants/actions';
import { ENTITIES } from '../../../../shared/constants/entities';
import { MarketplaceAccountsService } from '../../../marketplaceIntegrations/accounts/accounts.service';
import type { MarketplaceListingSnapshot } from '../../../marketplaceIntegrations/offers/mappers/marketplaceListingSnapshot';
import { translateEmagContent } from '../../../marketplaceIntegrations/offers/adapters/emag/emagOfferTranslations';
import { buildMarketplaceConnectionContext, loadOffersIntegration } from '../../../marketplaceIntegrations/providers/marketplaceConnection';
import { mapProductListingContent } from '../../../productListingTemplate/mappers/productListingContentMapper';
import { sanitizeListingHtml } from '../../../productListingTemplate/utils/rendering/listingHtml';
import { ProductRepository } from '../../repositories/productRepository';
import { ProductService } from '../../product.service';
import { ProductListingDraftSnapshotSchema } from '../../schemas/product.schema';
import type { ProductListingDraftJobData } from '../../types/product.types';

async function processListingDraft(job: Job<ProductListingDraftJobData>, token?: string) {
    const { listingId, productId, fitmentId, settings, requestedByUserId } = job.data;
    const attemptId = job.data.attemptId ?? listingId;
    try {
        if (!await ProductRepository.isListingDraftActive(listingId, attemptId)) return;
        const product = await ProductRepository.findById(productId);
        const listing = product?.externalListings.find(({ id }) => id === listingId);
        if (!product || !listing) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Sprawdź dane produktu powiązanego ze szkicem.');
        if (listing.syncStatus !== 'PENDING') return;

        const fitment = product.productFitments.find(({ id }) => id === fitmentId);
        if (!fitment) throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Dopasowanie produktu zostało usunięte.');
        const { title, description, listingContentError } = mapProductListingContent({
            ...product, productFitments: [{ ...fitment, isPrimary: true }],
        });
        if (!title || !description || !product.price || product.price.lte(0) || product.quantity === null || !product.producer || !product.imagesUrls.length) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422,
                listingContentError ?? 'Uzupełnij tytuł, opis, cenę, stan, producenta i zdjęcia produktu.');
        }
        const { integration, adapter } = await loadOffersIntegration(settings.integrationId, listing.channel);
        if (!adapter.createListingDraft) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Tworzenie szkiców tego kanału nie jest dostępne.');
        }
        const defaults = await MarketplaceAccountsService.getPublicationDefaults(integration.id);
        const includePhotosInDescription = (listing.channel === 'ALLEGRO' || listing.channel === 'ERLI')
            && (product.includePhotosInDescription ?? job.data.includePhotosInDescription);
        const market = integration.market === 'RO' || integration.market === 'HU' || integration.market === 'BG' ? integration.market : null;
        const snapshot = ProductListingDraftSnapshotSchema.safeParse((await ProductRepository.findListingDraftSnapshot(productId, listingId))?.marketplaceSnapshot);
        const submissionStarted = snapshot.success ? snapshot.data.draftCreation.submissionStarted : Boolean(job.data.submissionStarted);
        let emagTranslations = job.data.emagTranslations;
        if (listing.channel === 'EMAG' && market && !emagTranslations?.[market]) {
            const translated = await translateEmagContent({ title, description }, 'pl', market.toLowerCase());
            emagTranslations = { ...emagTranslations, [market]: { title: translated.title ?? title, description: translated.description ?? description } };
        }
        const draft = await adapter.createListingDraft(buildMarketplaceConnectionContext(integration), {
            id: listingId, settings, defaults, title, description, sku: product.sku, ean: product.ean,
            producer: product.producer.name, grossPrice: product.price.toString(), quantity: product.quantity,
            weight: product.weight?.toString() ?? null, images: product.imagesUrls,
            descriptionImages: includePhotosInDescription ? [...new Set([...product.descriptionImagesUrls, ...product.imagesUrls])] : [],
            emagTranslations,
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
            submittedSku: snapshot.success ? snapshot.data.draftCreation.submittedSku : undefined,
            confirmMissingAllegroDraft: job.data.confirmMissingAllegroDraft,
            setSubmissionStarted: async (submissionStarted) => {
                const recorded = await ProductRepository.recordListingDraftSubmission(listingId, attemptId, settings, submissionStarted ? product.sku : null);
                if (!recorded.count) {
                    throw new AppError(ErrorNames.CONFLICT, 409, 'Szkic, produkt lub integracja są już niedostępne.');
                }
                await job.updateData({ ...job.data, submissionStarted, confirmMissingAllegroDraft: false });
            },
        });
        let verifiedSnapshot: MarketplaceListingSnapshot | undefined;
        if (!draft.error && (submissionStarted || job.data.attemptId)) {
            try {
                const verified = await ProductService.verifyListingDraft(product, listing, draft.externalId, { integration, adapter });
                draft.error = verified.error;
                verifiedSnapshot = verified.snapshot;
            } catch (error) {
                draft.error = error instanceof AppError ? error.message : 'Nie udało się potwierdzić danych istniejącego szkicu.';
            }
        }
        const translation = market ? emagTranslations?.[market] : undefined;
        await ProductRepository.saveListingDraft(listingId, attemptId, product.contentVersion, draft, verifiedSnapshot ?? {
            category: settings.categoryId,
            ...(listing.channel === 'EMAG' ? {
                title: translation?.title ?? title,
                description: JSON.stringify([{ items: [{
                    type: 'TEXT', content: sanitizeListingHtml(translation?.description ?? description, false, ['h1']),
                }] }]),
            } : {}),
        });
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
            await ProductRepository.failListingDrafts([{ listingId, attemptId }], message);
            if (!retryable) throw new UnrecoverableError(message);
        }
        throw error;
    }
}

export function createProductListingCreationWorker() {
    const worker = new Worker<ProductListingDraftJobData>(BULLMQ_QUEUE_NAMES.PRODUCT_LISTING_CREATION, processListingDraft, {
        connection: createBullmqWorkerRedisConnectionOptions(),
        prefix: BULLMQ_PREFIX,
        concurrency: 1,
    });
    worker.on('failed', (job) => {
        if (!job) return;
        void job.getState().then((state) => {
            if (state === 'failed') {
                return ProductRepository.failListingDrafts([job.data], 'Zadanie tworzenia szkicu nie zostało zakończone.');
            }
        }).catch((error: unknown) => appWinston.error('Nie udało się zapisać końcowego stanu zadania szkicu.', error));
    });
    return { worker };
}
