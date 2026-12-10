import { Prisma } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { UploadedFile } from '../../../../../types/upload.types';
import { sanitizeListingHtml } from '../../../../productListingTemplate/utils/rendering/listingHtml';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { PrestashopConnectionSchema } from '../../../providers/prestashop/prestashopConnection.schema';
import type { MarketplaceListingUpdate } from '../../schemas/offers.schema';
import type { MarketplaceOffersAdapter, MarketplaceListingDetails, MarketplaceListingEditOptions, MarketplaceListingImages, MarketplaceListingPublication, MarketplaceListingsPage, MarketplaceListingsPageOptions } from '../../types/offers.types';
import type { PrestashopOfferChanges } from './types/prestashopOffers.request.types';
import { PrestashopOffersApiClient } from './prestashopOffers.apiClient';
import { PrestashopOffersQuerySchema, type PrestashopFeatureDefinition, type PrestashopOfferForEdit } from './prestashopOffers.schema';
import {
    mapPrestashopCategoryOptions, mapPrestashopFeatureOptions,
    mapPrestashopListingEditOptions, mapPrestashopListingImages, mapPrestashopOfferDetails, mapPrestashopPublicationStatus,
} from './prestashopOfferDetails.mapper';
import { getListingLanguage, getPrestashopGrossPrice, getPrestashopNetPrice, getPrestashopTranslation } from './prestashopOffers.utils';

const editableFeatureNames = ['Marka', 'Model'];

function getBaseStockId(product: Pick<PrestashopOfferForEdit, 'associations'>) {
    return product.associations?.stock_availables?.find((stock) => stock.id_product_attribute === '0')?.id;
}

function preparePrestashopOfferUpdate(
    product: PrestashopOfferForEdit,
    input: MarketplaceListingUpdate,
    changedFeatures: Map<string, string[]>,
    languageId?: string,
): PrestashopOfferChanges | null {
    const categoryId = input.categoryId !== product.id_category_default ? input.categoryId : undefined;
    const coverImageId = input.coverImageId !== product.id_default_image ? input.coverImageId : undefined;
    if (coverImageId && !product.associations?.images?.some(({ id }) => id === coverImageId)) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybrane zdjęcie nie należy do tej oferty.');
    }

    const fields: PrestashopOfferChanges['fields'] = {};
    if (input.reference !== undefined && input.reference !== (product.reference ?? '')) fields.reference = input.reference;
    if (input.ean !== undefined && input.ean !== (product.ean13 ?? '')) fields.ean13 = input.ean;
    const grossPrice = input.grossPrice === undefined ? undefined : new Prisma.Decimal(input.grossPrice).toFixed(2);
    if (grossPrice !== undefined && grossPrice !== getPrestashopGrossPrice(product.price)) fields.price = getPrestashopNetPrice(grossPrice);

    const translations: PrestashopOfferChanges['translations'] = {};
    if (input.title !== undefined && input.title !== getPrestashopTranslation(product.name, languageId)) translations.name = input.title;
    for (const [field, next, current] of [
        ['description_short', input.summary, product.description_short],
        ['description', input.description, product.description],
    ] as const) {
        if (next === undefined) continue;
        const html = sanitizeListingHtml(next, true);
        if (html !== sanitizeListingHtml(getPrestashopTranslation(current, languageId), true)) translations[field] = html;
    }

    if (!coverImageId && !categoryId && !changedFeatures.size && !Object.keys(fields).length && !Object.keys(translations).length) return null;

    const currentCategoryIds = (product.associations?.categories ?? []).map(({ id }) => id);
    const categories = categoryId && !currentCategoryIds.includes(categoryId)
        ? [...new Set([...currentCategoryIds, product.id_category_default, categoryId].filter((id) => id !== '0'))]
        : undefined;
    // PrestaShop replaces the association. Preserve all features omitted from this edit.
    const features = changedFeatures.size ? [
        ...(product.associations?.product_features ?? []).filter(({ id }) => !changedFeatures.has(id)),
        ...[...changedFeatures].flatMap(([id, values]) => values.map((value) => ({ id, id_feature_value: value }))),
    ] : undefined;

    return { fields, translations, languageId, coverImageId, categoryId, categories, features };
}

function matchesPrestashopOfferUpdate(
    saved: PrestashopOfferForEdit,
    changes: PrestashopOfferChanges,
    changedFeatures: Map<string, string[]>,
) {
    const { fields, translations, languageId, categoryId, coverImageId } = changes;
    if ((fields.reference !== undefined && fields.reference !== (saved.reference ?? '')) ||
        (fields.ean13 !== undefined && fields.ean13 !== (saved.ean13 ?? '')) ||
        (fields.price !== undefined && getPrestashopGrossPrice(saved.price) !== getPrestashopGrossPrice(fields.price)) ||
        (categoryId !== undefined && saved.id_category_default !== categoryId) ||
        (coverImageId !== undefined && saved.id_default_image !== coverImageId)) {
        return false;
    }

    if (translations.name !== undefined && translations.name !== getPrestashopTranslation(saved.name, languageId)) return false;
    for (const [field, value] of [['description_short', saved.description_short], ['description', saved.description]] as const) {
        if (translations[field] !== undefined && translations[field] !== sanitizeListingHtml(getPrestashopTranslation(value, languageId), true)) {
            return false;
        }
    }

    const savedFeatures = saved.associations?.product_features ?? [];
    return [...changedFeatures].every(([id, values]) => {
        const actualValues = new Set(savedFeatures.filter((feature) => feature.id === id).map((feature) => feature.id_feature_value));
        return actualValues.size === values.length && values.every((value) => actualValues.has(value));
    });
}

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
        const product = await PrestashopOffersApiClient.getOfferPublication(baseUrl, apiKey, shopId, externalId);
        return { publicationStatus: mapPrestashopPublicationStatus(product), operationId: null, retryAfterMs: 0, error: null };
    }

    async getListingDetails(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingDetails> {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const product = await PrestashopOffersApiClient.getOffer(baseUrl, apiKey, shopId, externalId);
        // Keep one language across the title, descriptions, category and features.
        const languageId = getListingLanguage(product.name);
        const stockId = getBaseStockId(product);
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

    async getListingEditOptions(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingEditOptions> {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const product = await PrestashopOffersApiClient.getOfferForEdit(baseUrl, apiKey, shopId, externalId);
        const stockId = getBaseStockId(product);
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
        const connection = this.ensureConnectionConfiguration(context);
        const { baseUrl, apiKey, shopId } = connection;
        const warnings: string[] = [];
        const [product, catalogue] = await Promise.all([
            PrestashopOffersApiClient.getOfferForEdit(baseUrl, apiKey, shopId, externalId),
            PrestashopOffersApiClient.getFeatures(baseUrl, apiKey, shopId).catch(() => {
                warnings.push('Nie udało się pobrać listy cech ze sklepu.');
                return null;
            }),
        ]);
        const assigned = product.associations?.product_features ?? [];
        const [matches, assignedValues] = await Promise.all([
            this.resolveEditableFeatures(connection, catalogue?.product_features ?? [], assigned.map(({ id }) => id)),
            assigned.length ? PrestashopOffersApiClient.getFeatureValues(baseUrl, apiKey, shopId, assigned.map(({ id_feature_value }) => id_feature_value)).catch(() => null) : null,
        ]);
        const features = await Promise.all(matches.map(async (feature) => {
            const values = feature.id === null ? null : await PrestashopOffersApiClient.getEditableFeatureValues(baseUrl, apiKey, shopId, feature.id).catch(() => {
                warnings.push(`Nie udało się pobrać listy wartości dla cechy „${feature.name}”.`);
                return null;
            });
            return { ...feature, values: values?.product_feature_values ?? [] };
        }));
        return mapPrestashopFeatureOptions(product, {
            languageId: getListingLanguage(product.name),
            features,
            assignedValues: assignedValues?.product_feature_values ?? [],
            warnings,
        });
    }

    async updateListing(context: MarketplaceConnectionContext, externalId: string, input: MarketplaceListingUpdate): Promise<void> {
        if (input.allegro || (input.reference?.length ?? 0) > 64 || (input.coverImageId && !/^[1-9]\d{0,15}$/.test(input.coverImageId))) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Przekazano nieprawidłowe pola edycji PrestaShop.');
        }
        const connection = this.ensureConnectionConfiguration(context);
        const { baseUrl, apiKey, shopId } = connection;
        const requestedFeatures = Object.entries(input.featureValues ?? {});
        const [category, product, catalogue] = await Promise.all([
            input.categoryId ? PrestashopOffersApiClient.getCategory(baseUrl, apiKey, shopId, input.categoryId) : null,
            PrestashopOffersApiClient.getOfferForEdit(baseUrl, apiKey, shopId, externalId),
            requestedFeatures.length ? PrestashopOffersApiClient.getFeatures(baseUrl, apiKey, shopId).catch(() => null) : null,
        ]);
        if (input.categoryId && category?.category.id !== input.categoryId) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybrana kategoria nie jest dostępna w tym sklepie.');
        }

        const changedFeatures = await this.prepareFeatureChanges(connection, product, catalogue?.product_features ?? [], requestedFeatures);
        const changes = preparePrestashopOfferUpdate(product, input, changedFeatures, getListingLanguage(product.name));
        if (changes && Object.keys(changes.translations).length && !changes.languageId) {
            const { languages } = await PrestashopOffersApiClient.getActiveLanguages(baseUrl, apiKey, shopId);
            if (languages.length !== 1) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nie udało się ustalić języka opisu w tym sklepie.');
            }
            changes.languageId = languages[0].id;
        }
        const stockId = getBaseStockId(product);
        let quantity: number | undefined;
        if (input.quantity !== undefined) {
            if (!stockId) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nie znaleziono stanu magazynowego tej oferty.');
            const { stock_available } = await PrestashopOffersApiClient.getStock(baseUrl, apiKey, shopId, stockId);
            if (stock_available.id_product !== product.id || stock_available.id_product_attribute !== '0') {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nie znaleziono stanu magazynowego tej oferty.');
            }
            if (stock_available.quantity !== input.quantity) quantity = input.quantity;
        }

        if (changes) {
            await PrestashopOffersApiClient.updateOffer(baseUrl, apiKey, shopId, externalId, changes);
            const saved = await PrestashopOffersApiClient.getOfferForEdit(baseUrl, apiKey, shopId, externalId);
            if (!matchesPrestashopOfferUpdate(saved, changes, changedFeatures)) {
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'PrestaShop nie potwierdził wszystkich danych oferty. Sprawdź podgląd przed ponownym zapisem.');
            }
        }
        if (stockId && quantity !== undefined) {
            try {
                await this.updateAndConfirmStock(connection, product.id, stockId, quantity);
            } catch (error) {
                if (!changes) throw error;
                const reason = error instanceof AppError ? error.message : 'Sprawdź połączenie ze sklepem.';
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, `Dane oferty zapisano, ale nie udało się potwierdzić stanu. ${reason}`);
            }
        }
    }

    async updateListingImage(context: MarketplaceConnectionContext, externalId: string, change: { file: UploadedFile } | { imageId: string }): Promise<MarketplaceListingImages> {
        if ('imageId' in change && !/^[1-9]\d{0,15}$/.test(change.imageId)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nieprawidłowy identyfikator zdjęcia PrestaShop.');
        }
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const before = mapPrestashopListingImages(await PrestashopOffersApiClient.getOfferForEdit(baseUrl, apiKey, shopId, externalId), baseUrl);
        if ('file' in change) {
            await PrestashopOffersApiClient.uploadImage(baseUrl, apiKey, shopId, externalId, change.file);
        } else {
            if (!before.images.some(({ id }) => id === change.imageId)) return before;
            await PrestashopOffersApiClient.deleteImage(baseUrl, apiKey, shopId, externalId, change.imageId);
        }
        const after = mapPrestashopListingImages(await PrestashopOffersApiClient.getOfferForEdit(baseUrl, apiKey, shopId, externalId), baseUrl);
        const confirmed = 'file' in change
            ? after.images.some(({ id }) => !before.images.some((image) => image.id === id))
            : after.images.every(({ id }) => id !== change.imageId);
        if (!confirmed) throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'PrestaShop nie potwierdził zmiany zdjęcia. Otwórz edycję ponownie, żeby sprawdzić aktualną listę.');
        return after;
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

    private async updateAndConfirmStock(
        { baseUrl, apiKey, shopId }: ReturnType<PrestashopOffersAdapter['ensureConnectionConfiguration']>,
        productId: string,
        stockId: string,
        quantity: number,
    ) {
        await PrestashopOffersApiClient.updateStock(baseUrl, apiKey, shopId, stockId, quantity);
        const { stock_available } = await PrestashopOffersApiClient.getStock(baseUrl, apiKey, shopId, stockId);
        if (stock_available.id_product !== productId || stock_available.id_product_attribute !== '0' || stock_available.quantity !== quantity) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'PrestaShop nie potwierdził zmiany stanu.');
        }
    }

    private async prepareFeatureChanges(
        connection: ReturnType<PrestashopOffersAdapter['ensureConnectionConfiguration']>,
        product: PrestashopOfferForEdit,
        catalogue: PrestashopFeatureDefinition[],
        requested: [string, string[]][],
    ) {
        const changes = new Map<string, string[]>();
        if (!requested.length) return changes;
        const { baseUrl, apiKey, shopId } = connection;
        const current = product.associations?.product_features ?? [];
        const matches = await this.resolveEditableFeatures(connection, catalogue, current.map(({ id }) => id), requested.map(([id]) => id));
        const allowedIds = new Set(matches.map(({ id }) => id));
        if (requested.some(([id]) => !allowedIds.has(id))) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'W tym sklepie możesz zmieniać tylko cechy Marka i Model dostępne w formularzu.');
        }

        await Promise.all(requested.map(async ([id, values]) => {
            const existing = new Set(current.filter((feature) => feature.id === id).map((feature) => feature.id_feature_value));
            const newIds = values.filter((valueId) => !existing.has(valueId));
            if (newIds.length) {
                const { product_feature_values } = await PrestashopOffersApiClient.getEditableFeatureValues(baseUrl, apiKey, shopId, id, newIds);
                if (newIds.some((valueId) => !product_feature_values.some(
                    (value) => value.id === valueId && value.id_feature === id && !value.custom,
                ))) {
                    throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybrana wartość nie należy do tej cechy lub nie jest dostępna w sklepie.');
                }
            }
            if (existing.size !== values.length || newIds.length) changes.set(id, values);
        }));
        return changes;
    }

    private async resolveEditableFeatures(
        { baseUrl, apiKey, shopId }: ReturnType<PrestashopOffersAdapter['ensureConnectionConfiguration']>,
        catalogue: PrestashopFeatureDefinition[],
        assignedIds: string[],
        requestedIds: string[] = [],
    ) {
        const assigned = new Set(assignedIds);
        const definitions = new Map(catalogue.map((feature) => [feature.id, feature]));
        const directIds = [...new Set([...assigned, ...requestedIds])].filter((id) => !definitions.has(id));
        const direct = directIds.length ? await PrestashopOffersApiClient.getFeatures(baseUrl, apiKey, shopId, directIds).catch((error: unknown) => {
            if (requestedIds.length) throw error;
            return null;
        }) : null;
        for (const feature of direct?.product_features ?? []) definitions.set(feature.id, feature);
        const features = [...definitions.values()];

        return editableFeatureNames.map((name) => {
            const normalizedName = name.toLocaleLowerCase('pl-PL');
            const matches = features.filter((feature) => {
                const names = typeof feature.name === 'string' ? [feature.name] : feature.name.map(({ value }) => value);
                return names.some((value) => value.trim().toLocaleLowerCase('pl-PL') === normalizedName);
            });
            const assignedMatches = matches.filter(({ id }) => assigned.has(id));
            const match = assignedMatches.length === 1 ? assignedMatches[0] : matches.length === 1 ? matches[0] : null;
            return { name, id: match?.id ?? null };
        });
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
