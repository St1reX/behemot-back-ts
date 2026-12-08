import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { PrestashopConnectionSchema } from '../../../providers/prestashop/prestashopConnection.schema';
import type { MarketplaceOffersAdapter, MarketplaceListingDetails, MarketplaceListingPublication, MarketplaceListingsPage, MarketplaceListingsPageOptions } from '../../types/offers.types';
import { PrestashopOffersApiClient } from './prestashopOffers.apiClient';
import { PrestashopOffersQuerySchema } from './prestashopOffers.schema';
import { getPrestashopTranslation, mapPrestashopOfferDetails } from './prestashopOfferDetails.mapper';

export class PrestashopOffersAdapter implements MarketplaceOffersAdapter {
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
        const { product } = await PrestashopOffersApiClient.getOfferPublication(baseUrl, apiKey, shopId, externalId);
        if (product.id !== externalId) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'PrestaShop zwrócił inny produkt niż żądany.');
        }
        return { publicationStatus: product.active && product.state ? 'ACTIVE' : 'INACTIVE', operationId: null, retryAfterMs: 0, error: null };
    }

    async getListingDetails(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingDetails> {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const { product } = await PrestashopOffersApiClient.getOffer(baseUrl, apiKey, shopId, externalId);
        if (product.id !== externalId) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'PrestaShop zwrócił inny produkt niż żądany.');
        }
        // Keep one language across the title, descriptions, category and features.
        const languageId = Array.isArray(product.name)
            ? (product.name.find((translation) => translation.value.trim()) ?? product.name[0])?.id : undefined;
        const stockId = product.associations?.stock_availables?.find((stock) => stock.id_product_attribute === '0')?.id;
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
            else messages.push({ type: 'warning', message: 'PrestaShop zwrócił stan magazynowy innego produktu lub wariantu.' });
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

    async getListings(context: MarketplaceConnectionContext, options: MarketplaceListingsPageOptions = {}): Promise<MarketplaceListingsPage> {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const query = PrestashopOffersQuerySchema.parse(options);
        const page = await PrestashopOffersApiClient.getOffers(baseUrl, apiKey, shopId, query);
        const nextOffset = query.offset + page.products.length;

        return {
            listings: page.products.map((product) => {
                const isPublished = product.active && product.state;
                const url = new URL('../index.php', baseUrl);
                url.search = new URLSearchParams({ controller: 'product', id_product: product.id }).toString();

                return {
                    externalId: product.id,
                    externalReference: product.reference ?? null,
                    externalUrl: isPublished ? url.toString() : null,
                    publicationStatus: isPublished ? 'ACTIVE' : 'INACTIVE',
                };
            }),
            totalCount: null,
            nextOffset: page.products.length === query.limit ? nextOffset : null,
        };
    }

    private ensureConnectionConfiguration(context: MarketplaceConnectionContext) {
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
