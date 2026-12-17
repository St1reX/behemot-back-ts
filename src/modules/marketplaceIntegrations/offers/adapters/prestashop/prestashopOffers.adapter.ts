import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { UploadedFile } from '../../../../../types/upload.types';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { PrestashopConnectionSchema } from '../../../providers/prestashop/prestashopConnection.schema';
import { PrestashopListingIdSchema } from '../../schemas/offers.schema';
import type { MarketplaceListingUpdate } from '../../types/offers.request.types';
import type { MarketplaceListingDeletion, MarketplaceListingDeletionTarget, MarketplaceOffersAdapter, MarketplaceListingsPage, MarketplaceListingsPageOptions } from '../../types/offers.types';
import type { MarketplaceListingDetails, PrestashopListingEditOptions, MarketplaceListingImages, MarketplaceListingPublication } from '../../types/offers.response.types';
import { PrestashopOffersApiClient, type PrestashopOfferConnection } from './prestashopOffers.apiClient';
import { PrestashopOffersQuerySchema } from './prestashopOffers.schema';
import {
    mapPrestashopCategoryOptions, mapPrestashopListingEditOptions, mapPrestashopOfferDetails, mapPrestashopOfferPreview, mapPrestashopPublicationStatus,
} from './prestashopOffers.mapper';
import { loadPrestashopListingEditFeatures } from './editing/prestashopOfferFeatures';
import { updatePrestashopListing, updatePrestashopListingImage } from './editing/prestashopOfferUpdate';
import { getListingLanguage, getPrestashopBaseStockId, getPrestashopTranslation } from './prestashopOffers.utils';

export class PrestashopOffersAdapter implements MarketplaceOffersAdapter {
    async prepareListingDeletion(context: MarketplaceConnectionContext, { externalId }: MarketplaceListingDeletionTarget): Promise<MarketplaceListingDeletion> {
        if (!externalId) return { kind: 'deleted' };
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const exists = async () => {
            try {
                await PrestashopOffersApiClient.getOfferPublication(baseUrl, apiKey, shopId, externalId);
                return true;
            } catch (error) {
                if (error instanceof AppError && error.statusCode === 404) return false;
                throw error;
            }
        };
        if (!await exists()) return { kind: 'deleted' };

        return async () => {
            try {
                await PrestashopOffersApiClient.deleteProduct(baseUrl, apiKey, shopId, externalId);
            } catch (error) {
                if (!(error instanceof AppError && error.statusCode === 404)) throw error;
            }
            if (await exists()) throw new AppError(ErrorNames.CONFLICT, 409, 'PrestaShop nadal zwraca produkt dla tego sklepu.');
            return { kind: 'deleted' };
        };
    }

    async setListingPublication(context: MarketplaceConnectionContext, externalId: string, status: 'ACTIVE' | 'ENDED'): Promise<MarketplaceListingPublication> {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const active = status === 'ACTIVE';
        await PrestashopOffersApiClient.updateOfferActive(baseUrl, apiKey, shopId, externalId, active);
        const result = await this.getListingPublication(context, externalId);
        if (result.publicationStatus !== (active ? 'ACTIVE' : 'INACTIVE')) {
            return { ...result, error: 'PrestaShop nie potwierdził żądanego statusu produktu.' };
        }
        return result;
    }

    async getListingPublication(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingPublication> {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const product = await PrestashopOffersApiClient.getOfferPublication(baseUrl, apiKey, shopId, externalId);
        return { publicationStatus: mapPrestashopPublicationStatus(product), operationId: null, retryAfterMs: 0, error: null };
    }

    async getListingPreview(context: MarketplaceConnectionContext, externalId: string) {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const product = await PrestashopOffersApiClient.getOffer(baseUrl, apiKey, shopId, externalId);
        return mapPrestashopOfferPreview(product, baseUrl, getListingLanguage(product.name), null);
    }

    async getListingDetails(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingDetails> {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const product = await PrestashopOffersApiClient.getOffer(baseUrl, apiKey, shopId, externalId);
        // Keep one language across the title, descriptions, category and features.
        const languageId = getListingLanguage(product.name);
        const stockId = getPrestashopBaseStockId(product);
        const features = product.associations?.product_features ?? [];
        const [category, stock, featureNames, featureValues] = await Promise.allSettled([
            product.id_category_default !== '0' ? PrestashopOffersApiClient.getCategory(baseUrl, apiKey, shopId, product.id_category_default) : Promise.resolve(null),
            stockId ? PrestashopOffersApiClient.getStock(baseUrl, apiKey, shopId, stockId) : Promise.resolve(null),
            features.length ? PrestashopOffersApiClient.getFeatures(baseUrl, apiKey, shopId, features.map((feature) => feature.id)) : Promise.resolve({ product_features: [] }),
            features.length ? PrestashopOffersApiClient.getFeatureValues(baseUrl, apiKey, shopId, features.map((feature) => feature.id_feature_value)) : Promise.resolve({ product_feature_values: [] }),
        ]);
        const messages: MarketplaceListingDetails['messages'] = [];
        for (const [label, result] of [['nazwy kategorii', category], ['stanu magazynowego', stock], ['nazw cech', featureNames], ['wartości cech', featureValues]] as const) {
            if (result.status === 'rejected') {
                const reason = result.reason instanceof AppError ? result.reason.message : 'Błąd odczytu danych.';
                messages.push({ type: 'warning', message: `Nie udało się pobrać ${label}. ${reason}` });
            }
        }
        let quantity: number | null = null;
        if (stock.status === 'fulfilled' && stock.value) {
            const available = stock.value.stock_available;
            if (available.id_product === product.id && available.id_product_attribute === '0') quantity = available.quantity;
            else messages.push({ type: 'warning', message: 'PrestaShop zwrócił stan magazynowy innego produktu.' });
        } else if (!stockId) {
            messages.push({ type: 'warning', message: 'PrestaShop nie udostępnił powiązania ze stanem magazynowym produktu.' });
        }
        return mapPrestashopOfferDetails(product, baseUrl, {
            languageId,
            categoryName: category.status === 'fulfilled' && category.value ? getPrestashopTranslation(category.value.category.name, languageId) || null : null,
            quantity,
            featureNames: new Map(featureNames.status === 'fulfilled' ? featureNames.value.product_features.map((feature) => [feature.id, getPrestashopTranslation(feature.name, languageId)]) : []),
            featureValues: new Map(featureValues.status === 'fulfilled' ? featureValues.value.product_feature_values.map((feature) => [feature.id, getPrestashopTranslation(feature.value, languageId)]) : []),
            messages,
        });
    }

    async getListingEditOptions(context: MarketplaceConnectionContext, externalId: string): Promise<PrestashopListingEditOptions> {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const product = await PrestashopOffersApiClient.getOfferForEdit(baseUrl, apiKey, shopId, externalId);
        const stockId = getPrestashopBaseStockId(product);
        const warnings: string[] = [];
        const stock = stockId ? await PrestashopOffersApiClient.getStock(baseUrl, apiKey, shopId, stockId).catch(() => {
            warnings.push('Nie udało się pobrać stanu magazynowego ze sklepu.');
            return null;
        }) : null;
        const available = stock?.stock_available;
        return mapPrestashopListingEditOptions(product, baseUrl, {
            languageId: getListingLanguage(product.name),
            quantity: available?.id_product === product.id && available.id_product_attribute === '0' ? available.quantity : null,
            warnings,
        });
    }

    async getListingEditCategories(context: MarketplaceConnectionContext, languageId?: string) {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const { categories } = await PrestashopOffersApiClient.getCategories(baseUrl, apiKey, shopId);
        return mapPrestashopCategoryOptions(categories, languageId);
    }

    async getListingEditFeatures(context: MarketplaceConnectionContext, externalId: string) {
        return loadPrestashopListingEditFeatures(this.ensureConnectionConfiguration(context), externalId);
    }

    async updateListing(context: MarketplaceConnectionContext, externalId: string, input: MarketplaceListingUpdate): Promise<void> {
        if (input.allegro || input.erli || input.emag || (input.reference?.length ?? 0) > 64
            || (input.coverImageId && !PrestashopListingIdSchema.safeParse(input.coverImageId).success)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Przekazano nieprawidłowe pola edycji PrestaShop.');
        }
        await updatePrestashopListing(this.ensureConnectionConfiguration(context), externalId, input);
    }

    async updateListingImage(context: MarketplaceConnectionContext, externalId: string, change: { file: UploadedFile } | { imageId: string }): Promise<MarketplaceListingImages> {
        if ('imageId' in change && !PrestashopListingIdSchema.safeParse(change.imageId).success) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nieprawidłowy identyfikator zdjęcia PrestaShop.');
        }
        return updatePrestashopListingImage(this.ensureConnectionConfiguration(context), externalId, change);
    }

    async getListings(context: MarketplaceConnectionContext, options: MarketplaceListingsPageOptions = {}): Promise<MarketplaceListingsPage> {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const query = PrestashopOffersQuerySchema.parse(options);
        const page = await PrestashopOffersApiClient.getOffers(baseUrl, apiKey, shopId, query);
        const nextOffset = query.offset + page.products.length;

        return {
            listings: page.products.map((product) => {
                const publicationStatus = mapPrestashopPublicationStatus(product);
                const url = new URL('../index.php', baseUrl);
                url.search = new URLSearchParams({ controller: 'product', id_product: product.id }).toString();

                return {
                    externalId: product.id,
                    externalReference: product.reference ?? null,
                    externalUrl: publicationStatus === 'ACTIVE' ? url.toString() : null,
                    publicationStatus,
                };
            }),
            totalCount: null,
            nextOffset: page.products.length === query.limit ? nextOffset : null,
        };
    }

    private ensureConnectionConfiguration(context: MarketplaceConnectionContext): PrestashopOfferConnection {
        if (!context.apiKey) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma zapisanego klucza API PrestaShop.');
        }
        const parsed = PrestashopConnectionSchema.safeParse({ baseUrl: context.baseUrl, apiKey: context.apiKey });
        if (!parsed.success) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma poprawnego adresu API lub klucza API PrestaShop.');
        }
        if (!context.externalAccountId || !/^[1-9]\d*$/.test(context.externalAccountId)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma poprawnego identyfikatora sklepu PrestaShop. Sprawdź połączenie i odśwież dane konta.');
        }
        return { ...parsed.data, shopId: context.externalAccountId };
    }
}
