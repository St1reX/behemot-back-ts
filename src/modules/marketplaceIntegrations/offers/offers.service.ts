import { validateImageSignature } from '../../../config/multer';
import { AppError, ErrorNames } from '../../../errors/errorHandler';
import { createAuditLog } from '../../../infrastructure/audit/auditLogger';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import type { UploadedFile } from '../../../types/upload.types';
import { MarketplaceOffersRepository } from './repositories/offers.repository';
import type { MarketplaceListingUpdate } from './types/offers.request.types';
import type { MarketplaceListingPublication } from './types/offers.response.types';
import { buildOffersConnectionContext, loadOffersIntegration } from '../marketplaceOffersConnection';

export class MarketplaceOffersService {
    static async updateListingPublication(integrationId: string, listingId: string, userId: string, requestedStatus?: 'ACTIVE' | 'ENDED', operationId?: string): Promise<MarketplaceListingPublication> {
        try {
            const { externalId, integration, adapter } = await this.loadLinkedOffer(integrationId, listingId);
            const context = buildOffersConnectionContext(integration);
            let result: MarketplaceListingPublication;
            if (requestedStatus) {
                if (!adapter.setListingPublication) {
                    throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Zmiana aktywności ofert tego kanału nie jest jeszcze obsługiwana.');
                }
                result = await adapter.setListingPublication(context, externalId, requestedStatus);
            } else {
                if (!adapter.getListingPublication) {
                    throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Odczyt statusu publikacji ofert tego kanału nie jest jeszcze obsługiwany.');
                }
                result = await adapter.getListingPublication(context, externalId, operationId);
            }
            if (result.publicationStatus !== null) {
                await MarketplaceOffersRepository.updatePublicationStatus(integrationId, listingId, externalId, result.publicationStatus);
            }
            if (requestedStatus) {
                await createAuditLog({
                    userId, entityName: ENTITIES.INTEGRATION, entityId: integrationId, action: ACTIONS.UPDATE,
                    operationStatus: result.error ? 'FAILED' : 'SUCCESS', dataBefore: null,
                    dataAfter: { listingId, requestedStatus, ...result },
                    comment: result.error ?? (result.operationId ? 'Integracja przyjęła żądanie zmiany aktywności oferty.' : 'Potwierdzono zmianę aktywności oferty.'),
                });
            }
            return result;
        } catch (error) {
            if (requestedStatus) {
                await createAuditLog({
                    userId, entityName: ENTITIES.INTEGRATION, entityId: integrationId, action: ACTIONS.UPDATE,
                    operationStatus: 'FAILED', dataBefore: null,
                    dataAfter: { listingId, requestedStatus },
                    comment: error instanceof AppError ? error.message : 'Nie potwierdzono zmiany aktywności oferty. Przed ponowieniem należy sprawdzić jej status.',
                });
            }
            throw error;
        }
    }

    static async getListingDetails(integrationId: string, listingId: string) {
        const { externalId, integration, adapter } = await this.loadLinkedOffer(integrationId, listingId);
        if (!adapter.getListingDetails) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Podgląd ofert tego kanału nie jest jeszcze obsługiwany.');
        }
        return adapter.getListingDetails(buildOffersConnectionContext(integration), externalId);
    }

    static async getListingEditOptions(integrationId: string, listingId: string) {
        const { externalId, integration, adapter } = await this.loadLinkedOffer(integrationId, listingId);
        if (!adapter.getListingEditOptions) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Edycja ofert tego kanału nie jest jeszcze dostępna.');
        }
        return adapter.getListingEditOptions(buildOffersConnectionContext(integration), externalId);
    }

    static async getListingEditCategories(integrationId: string, listingId: string, languageId?: string) {
        const { integration, adapter } = await this.loadLinkedOffer(integrationId, listingId);
        if (!adapter.getListingEditCategories) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Edycja kategorii ofert tego kanału nie jest jeszcze dostępna.');
        }
        return adapter.getListingEditCategories(buildOffersConnectionContext(integration), languageId);
    }

    static async getListingEditFeatures(integrationId: string, listingId: string) {
        const { externalId, integration, adapter } = await this.loadLinkedOffer(integrationId, listingId);
        if (!adapter.getListingEditFeatures) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Edycja cech ofert tego kanału nie jest jeszcze dostępna.');
        }
        return adapter.getListingEditFeatures(buildOffersConnectionContext(integration), externalId);
    }

    static async updateListing(integrationId: string, listingId: string, userId: string, input: MarketplaceListingUpdate) {
        const { externalId, integration, adapter } = await this.loadLinkedOffer(integrationId, listingId);
        if (!adapter.updateListing || !adapter.getListingDetails) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Edycja ofert tego kanału nie jest jeszcze dostępna.');
        }
        const context = buildOffersConnectionContext(integration);
        const pending = await adapter.updateListing(context, externalId, input);
        await createAuditLog({
            userId, entityName: ENTITIES.INTEGRATION, entityId: integrationId, action: ACTIONS.UPDATE,
            operationStatus: 'SUCCESS', dataBefore: null, dataAfter: { listingId, ...input },
            comment: pending ? 'Integracja przyjęła zmiany w powiązanej ofercie do przetworzenia.' : 'Zapisano zmiany w powiązanej ofercie.',
        });
        return pending ?? { pending: false, details: await adapter.getListingDetails(context, externalId) };
    }

    static async updateListingImage(integrationId: string, listingId: string, userId: string, change: { file: UploadedFile } | { imageId: string }) {
        const { externalId, integration, adapter } = await this.loadLinkedOffer(integrationId, listingId);
        if (!adapter.updateListingImage) {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Edycja zdjęć ofert tego kanału nie jest jeszcze dostępna.');
        }
        if ('file' in change) await validateImageSignature(change.file);
        const images = await adapter.updateListingImage(buildOffersConnectionContext(integration), externalId, change);
        await createAuditLog({
            userId, entityName: ENTITIES.INTEGRATION, entityId: integrationId, action: ACTIONS.UPDATE,
            operationStatus: 'SUCCESS', dataBefore: null,
            dataAfter: { listingId, ...('imageId' in change ? { imageId: change.imageId } : {}) },
            comment: 'file' in change ? 'Dodano zdjęcie powiązanej oferty.' : 'Usunięto zdjęcie powiązanej oferty.',
        });
        return images;
    }

    private static async loadLinkedOffer(integrationId: string, listingId: string) {
        const listing = await MarketplaceOffersRepository.findLinkedListing(integrationId, listingId);
        if (!listing?.externalId) {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono powiązanej oferty.');
        }
        const { integration, adapter } = await loadOffersIntegration(integrationId, listing.channel);
        return { externalId: listing.externalId, integration, adapter };
    }
}
