import { OperationStatus } from '@prisma/client';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { createAuditLog, createAuditLogs } from '../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { BolmaService } from '../../bolma/bolma.service';
import { withBolmaCatalogLock } from '../../bolma/bolma.lock';
import type { MarketplaceListingDeletion, MarketplaceListingDeletionResult } from '../../marketplaceIntegrations/offers/types/offers.types';
import { buildMarketplaceConnectionContext, loadOffersIntegration } from '../../marketplaceIntegrations/providers/marketplaceConnection';
import { ProductDeletionRepository } from '../repositories/productDeletionRepository';
import { ProductListingDraftSnapshotSchema } from '../schemas/productListingSnapshot.schema';
import type { DeleteProductResponse, ProductResponse } from '../types/product.response.types';
import type { ConfirmedListing, ProductRecord } from '../types/product.types';
import { ProductService } from './product.service';

export class ProductDeletionService {
    static async deleteProduct(productId: string, canDeleteExternalListings: boolean): Promise<DeleteProductResponse> {
        const product = await ProductService.getProduct(productId);
        if (!product.isLegacy && (product.externalListings.length || product.bolmaListings.length || product.deletionStatus) && !canDeleteExternalListings) {
            throw new AppError(ErrorNames.FORBIDDEN, 403, 'Usunięcie produktów i ofert z katalogów zewnętrznych wymaga uprawnień do edycji integracji.');
        }
        if (product.deletionStatus === 'PENDING') throw new AppError(ErrorNames.CONFLICT, 409, 'Usuwanie tego produktu już trwa.');
        const startedAt = new Date();
        await ProductDeletionRepository.reserveDeletion(productId, product.updatedAt, startedAt);
        let keepBlocked = product.deletionStatus === 'FAILED';
        try {
            const current = await ProductService.getProductRecord(productId);
            if (current.isLegacy !== product.isLegacy || (!current.isLegacy && !canDeleteExternalListings
                && (current.externalListings.length || current.bolmaListings.length))) {
                throw new AppError(ErrorNames.CONFLICT, 409, 'Powiązania produktu zmieniły się. Odśwież dane.');
            }
            const confirmed = current.isLegacy ? null : await this.deleteProductFromIntegrations(current, startedAt, () => {
                keepBlocked = true;
            });
            return await this.deleteProductWithRelations(product, startedAt, confirmed);
        } catch (error) {
            const message = error instanceof AppError ? error.message : 'Nie potwierdzono usunięcia produktu. Ponów usuwanie.';
            await ProductDeletionRepository.interruptDeletion(productId, startedAt, keepBlocked ? message : null);
            throw error;
        }
    }

    private static async deleteProductFromIntegrations(existingProduct: ProductRecord, startedAt: Date, markStarted: () => void) {
        const productId = existingProduct.id;
        const listings = existingProduct.externalListings;
        type Listing = (typeof listings)[number];
        const deletions: { listing: Listing; remove: MarketplaceListingDeletion }[] = [];
        const confirmedListings: ConfirmedListing[] = [];
        let completed = 0;
        const recordResult = async (listing: Listing, result: MarketplaceListingDeletionResult, executed: boolean) => {
            const { id, externalId, publicationStatus } = listing;
            if (result.kind === 'publication') {
                confirmedListings.push({ id, externalId, publicationStatus: result.publicationStatus });
                if (!executed && publicationStatus === result.publicationStatus) return;
            }
            await ProductDeletionRepository.saveListingDeletionResult(startedAt, productId, { id, externalId }, result);
            completed++;
            await createAuditLog({
                entityName: ENTITIES.PRODUCT, entityId: productId, action: ACTIONS.UPDATE, operationStatus: 'SUCCESS',
                comment: result.kind === 'deleted'
                    ? `Potwierdzono brak oferty na koncie „${listing.integration.name}” i usunięto jej powiązanie.`
                    : `Potwierdzono, że oferta na koncie „${listing.integration.name}” nie jest aktywna.`,
                dataBefore: { listingId: id, externalId, publicationStatus },
                dataAfter: result.kind === 'deleted' ? null : { listingId: id, externalId, ...result },
            });
        };
        const deletionError = (listing: Listing, error: unknown) => {
            if (!(error instanceof AppError)) return error;
            const progress = completed ? ` Zapisano lokalnie wyniki dla ${completed} ofert.` : '';
            return new AppError(ErrorNames.CONFLICT, 409, `Konto „${listing.integration.name}”. ${error.message}${progress}`);
        };
        for (const listing of listings) {
            try {
                const draft = !listing.externalId && listing.syncStatus === 'FAILED'
                    ? ProductListingDraftSnapshotSchema.safeParse(listing.marketplaceSnapshot).data?.draftCreation : undefined;
                if (draft && !draft.submissionStarted) {
                    deletions.push({ listing, remove: { kind: 'deleted' } });
                    continue;
                }
                await ProductDeletionRepository.renewDeletion(productId, startedAt);
                const { integration, adapter } = await loadOffersIntegration(listing.integrationId, listing.integration.channel);
                if (!adapter.prepareListingDeletion) {
                    throw new AppError(ErrorNames.CONFLICT, 409, 'Trwałe usuwanie ofert tej integracji jest niedostępne.');
                }
                const deletion = await adapter.prepareListingDeletion(buildMarketplaceConnectionContext(integration), {
                    id: listing.id, externalId: listing.externalId, sku: draft?.submittedSku ?? existingProduct.sku,
                });
                deletions.push({ listing, remove: deletion });
            } catch (error) {
                throw deletionError(listing, error);
            }
        }

        for (const { listing, remove } of deletions) {
            try {
                await ProductDeletionRepository.renewDeletion(productId, startedAt);
                if (typeof remove === 'function' || remove.kind === 'deleted') markStarted();
                if (typeof remove === 'function') await recordResult(listing, await remove(), true);
                else await recordResult(listing, remove, false);
            } catch (error) {
                throw deletionError(listing, error);
            }
        }

        if (existingProduct.bolmaListings.length) {
            const ids = existingProduct.bolmaListings.map(({ externalId }) => externalId);
            await withBolmaCatalogLock(() => false, async (_token, ensureActive) => {
                await ensureActive();
                await ProductDeletionRepository.renewDeletion(productId, startedAt);
                markStarted();
                await BolmaService.deleteProducts(ids, existingProduct.sku);
            });
            await createAuditLog({
                entityName: ENTITIES.PRODUCT, entityId: productId, action: ACTIONS.UPDATE, operationStatus: OperationStatus.SUCCESS,
                comment: 'Usunięto wpisy z katalogu Bolmy.', dataBefore: { externalIds: ids }, dataAfter: null,
            });
        }
        return confirmedListings;
    }

    private static async deleteProductWithRelations(
        existingProduct: ProductResponse, startedAt: Date,
        confirmedListings: ConfirmedListing[] | null,
    ): Promise<DeleteProductResponse> {
        const productId = existingProduct.id;
        const { fitments, crossReferences } = await ProductDeletionRepository.softDeleteWithRelations(startedAt, productId, new Date(), confirmedListings);

        const relatedRecords = [
            [ENTITIES.PRODUCT_FITMENT, fitments],
            [ENTITIES.PRODUCT_CROSS_REFERENCE, crossReferences],
        ] as const;

        await createAuditLogs([
            ...relatedRecords.flatMap(([entityName, records]) => records.map((record) => ({
                entityName,
                entityId: record.id,
                action: ACTIONS.DELETE,
                operationStatus: OperationStatus.SUCCESS,
                comment: `Usunięto wraz z produktem ${existingProduct.sku} (${productId}).`,
                dataBefore: record,
                dataAfter: null,
            }))),
            {
                entityName: ENTITIES.PRODUCT,
                entityId: productId,
                action: ACTIONS.DELETE,
                operationStatus: OperationStatus.SUCCESS,
                dataBefore: existingProduct,
                dataAfter: null,
            },
        ]);

        return {
            message: 'Usunięto produkt.',
        };
    }
}
