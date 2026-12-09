import { Prisma } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { sanitizeListingHtml } from '../../../../productListingTemplate/utils/rendering/listingHtml';
import type { UploadedFile } from '../../../../../types/upload.types';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { PrestashopConnectionSchema } from '../../../providers/prestashop/prestashopConnection.schema';
import type { MarketplaceListingUpdate } from '../../schemas/offers.schema';
import type { MarketplaceOffersAdapter, MarketplaceListingDetails, MarketplaceListingEditOptions, MarketplaceListingImages, MarketplaceListingPublication, MarketplaceListingsPage, MarketplaceListingsPageOptions } from '../../types/offers.types';
import { PrestashopOffersApiClient } from './prestashopOffers.apiClient';
import { PrestashopOffersQuerySchema, type PrestashopLocalizedText } from './prestashopOffers.schema';
import { getPrestashopGrossPrice, getPrestashopNetPrice, getPrestashopOfferImages, getPrestashopTranslation, mapPrestashopOfferDetails, mapPrestashopPublicationStatus } from './prestashopOfferDetails.mapper';

const editableFeatureNames = ['Marka', 'Model'];
type OfferForEdit = Awaited<ReturnType<typeof PrestashopOffersApiClient.getOfferForEdit>>;

function hasVariants(product: OfferForEdit) {
    return Boolean(product.associations?.combinations?.length ||
        product.associations?.stock_availables?.some((stock) => stock.id_product_attribute !== '0'));
}

function simpleStockId(product: OfferForEdit) {
    return hasVariants(product) ? undefined : product.associations?.stock_availables?.find((stock) => stock.id_product_attribute === '0')?.id;
}

function listingImages(product: OfferForEdit, baseUrl: string): MarketplaceListingImages {
    const images = getPrestashopOfferImages(baseUrl, product.associations?.images ?? [], product.id_default_image);
    return { images, coverImageId: images.find(({ id }) => id === product.id_default_image)?.id ?? null };
}

function getListingLanguage(name: PrestashopLocalizedText) {
    return Array.isArray(name) ? (name.find((translation) => translation.value.trim()) ?? name[0])?.id : undefined;
}

function matchEditableFeatures(features: { id: string; name: PrestashopLocalizedText }[], assignedIds: Set<string>) {
    return editableFeatureNames.map((name) => {
        const matches = features.filter((feature) => {
            const names = typeof feature.name === 'string' ? [feature.name] : feature.name.map(({ value }) => value);
            return names.some((value) => value.trim().toLocaleLowerCase('pl-PL') === name.toLocaleLowerCase('pl-PL'));
        });
        const assigned = matches.filter(({ id }) => assignedIds.has(id));
        const match = assigned.length === 1 ? assigned[0] : matches.length === 1 ? matches[0] : null;
        return { name, id: match?.id ?? null };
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

    async getListingEditOptions(context: MarketplaceConnectionContext, externalId: string): Promise<MarketplaceListingEditOptions> {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const [productResult, categoryResult, featureResult] = await Promise.allSettled([
            PrestashopOffersApiClient.getOfferForEdit(baseUrl, apiKey, shopId, externalId),
            PrestashopOffersApiClient.getCategories(baseUrl, apiKey, shopId),
            PrestashopOffersApiClient.getFeatures(baseUrl, apiKey, shopId),
        ]);
        if (productResult.status === 'rejected') throw productResult.reason;
        const product = productResult.value;
        const warnings: string[] = [];
        for (const [label, result] of [['kategorii', categoryResult], ['cech', featureResult]] as const) {
            if (result.status === 'rejected') {
                warnings.push(`Nie udało się pobrać ${label}. ${result.reason instanceof AppError ? result.reason.message : 'Błąd odczytu danych.'}`);
            }
        }
        const categories = categoryResult.status === 'fulfilled' ? categoryResult.value.categories : [];
        const languageId = getListingLanguage(product.name);
        const assignedFeatures = product.associations?.product_features ?? [];
        const assignedIds = new Set(assignedFeatures.map(({ id }) => id));
        const stockId = simpleStockId(product);
        const [assignedDefinitions, assignedValues, stock] = await Promise.allSettled([
            assignedIds.size ? PrestashopOffersApiClient.getFeatures(baseUrl, apiKey, shopId, [...assignedIds]) : null,
            assignedFeatures.length ? PrestashopOffersApiClient.getFeatureValues(baseUrl, apiKey, shopId, assignedFeatures.map(({ id_feature_value }) => id_feature_value)) : null,
            stockId ? PrestashopOffersApiClient.getStock(baseUrl, apiKey, shopId, stockId) : null,
        ]);
        const featureDefinitions = new Map((featureResult.status === 'fulfilled' ? featureResult.value.product_features : []).map((feature) => [feature.id, feature]));
        if (assignedDefinitions.status === 'fulfilled') {
            for (const feature of assignedDefinitions.value?.product_features ?? []) featureDefinitions.set(feature.id, feature);
        }
        const matches = matchEditableFeatures([...featureDefinitions.values()], assignedIds);
        const featureValues = await Promise.allSettled(matches.map(({ id }) =>
            id === null ? null : PrestashopOffersApiClient.getEditableFeatureValues(baseUrl, apiKey, shopId, id),
        ));
        if (stock.status === 'rejected') warnings.push('Nie udało się pobrać stanu magazynowego ze sklepu.');
        const availableStock = stock.status === 'fulfilled' ? stock.value?.stock_available : undefined;
        const sortByName = (left: { name: string | null }, right: { name: string | null }) =>
            (left.name ?? '').localeCompare(right.name ?? '', 'pl');
        const getOptionName = (text: PrestashopLocalizedText) =>
            getPrestashopTranslation(text, languageId).trim() || (Array.isArray(text) ? text.find(({ value }) => value.trim())?.value.trim() : null) || null;
        const categoriesById = new Map(categories.map((category) => [category.id, category]));

        return {
            ...listingImages(product, baseUrl),
            title: getPrestashopTranslation(product.name, languageId),
            reference: product.reference ?? '',
            ean: product.ean13 ?? '',
            summary: sanitizeListingHtml(getPrestashopTranslation(product.description_short, languageId), true),
            description: sanitizeListingHtml(getPrestashopTranslation(product.description, languageId), true),
            grossPrice: getPrestashopGrossPrice(product.price),
            quantity: availableStock?.id_product === product.id && availableStock.id_product_attribute === '0'
                ? availableStock.quantity : null,
            hasVariants: hasVariants(product),
            categoryId: product.id_category_default === '0' ? null : product.id_category_default,
            categories: categories.flatMap((category) => {
                const path = [category];
                const seen = new Set([category.id]);
                let parent = categoriesById.get(category.id_parent);
                while (parent && !seen.has(parent.id)) {
                    seen.add(parent.id);
                    path.unshift(parent);
                    parent = categoriesById.get(parent.id_parent);
                }
                const first = path[0];
                const firstDepth = first.level_depth ?? (first.id_parent === '0' ? 0 : 1);
                if ((category.level_depth ?? firstDepth + path.length - 1) < 2) return [];
                const names = path.filter((part, index) => (part.level_depth ?? firstDepth + index) >= 2)
                    .map((part) => getOptionName(part.name)).filter(Boolean);
                return [{ id: category.id, name: names.join(' › ') || null }];
            }).sort(sortByName),
            features: matches.flatMap(({ id, name }, index) => {
                if (id === null) return [];
                const valueIds = [...new Set(assignedFeatures
                    .filter((feature) => feature.id === id).map((feature) => feature.id_feature_value))];
                const valuesById = new Map<string, { id: string; name: string | null }>();
                if (assignedValues.status === 'fulfilled') {
                    for (const value of assignedValues.value?.product_feature_values ?? []) {
                        if (valueIds.includes(value.id)) valuesById.set(value.id, { id: value.id, name: getOptionName(value.value) });
                    }
                }
                const dictionary = featureValues[index];
                if (dictionary.status === 'fulfilled') {
                    for (const value of dictionary.value?.product_feature_values ?? []) {
                        if (value.id_feature === id && (!value.custom || valueIds.includes(value.id))) {
                            valuesById.set(value.id, { id: value.id, name: getOptionName(value.value) });
                        }
                    }
                } else {
                    warnings.push(`Nie udało się pobrać listy wartości dla cechy „${name}”.`);
                }
                const values = [...valuesById.values()].sort(sortByName);
                return [{ id, name, valueIds, values }];
            }),
            unavailableFeatures: matches.filter(({ id }) => id === null).map(({ name }) => name),
            warnings,
        };
    }

    async updateListing(context: MarketplaceConnectionContext, externalId: string, input: MarketplaceListingUpdate): Promise<void> {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const requestedFeatures = new Map(Object.entries(input.featureValues ?? {}).map(([id, values]) => [id, [...new Set(values)]]));
        const featureIds = [...requestedFeatures.keys()];
        const [category, product, features] = await Promise.all([
            input.categoryId ? PrestashopOffersApiClient.getCategory(baseUrl, apiKey, shopId, input.categoryId) : null,
            PrestashopOffersApiClient.getOfferForEdit(baseUrl, apiKey, shopId, externalId),
            featureIds.length ? PrestashopOffersApiClient.getFeatures(baseUrl, apiKey, shopId).catch(() => null) : null,
        ]);
        if (input.categoryId && category?.category.id !== input.categoryId) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybrana kategoria nie jest dostępna w tym sklepie.');
        }
        const currentFeatures = product.associations?.product_features ?? [];
        if (featureIds.length) {
            const assignedIds = new Set(currentFeatures.map(({ id }) => id));
            const directIds = [...new Set([...assignedIds, ...featureIds])];
            const { product_features } = await PrestashopOffersApiClient.getFeatures(baseUrl, apiKey, shopId, directIds);
            const definitions = new Map((features?.product_features ?? []).map((feature) => [feature.id, feature]));
            for (const feature of product_features) definitions.set(feature.id, feature);
            const allowedIds = new Set(matchEditableFeatures([...definitions.values()], assignedIds).map(({ id }) => id));
            if (featureIds.some((id) => !allowedIds.has(id))) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'W tym sklepie możesz zmieniać tylko cechy Marka i Model dostępne w formularzu.');
            }
        }
        const categoryId = input.categoryId !== product.id_category_default ? input.categoryId : undefined;
        const coverImageId = input.coverImageId !== product.id_default_image ? input.coverImageId : undefined;
        if (coverImageId && !product.associations?.images?.some(({ id }) => id === coverImageId)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybrane zdjęcie nie należy do tej oferty.');
        }
        await Promise.all([...requestedFeatures].map(async ([id, values]) => {
            const existing = new Set(currentFeatures.filter((feature) => feature.id === id).map((feature) => feature.id_feature_value));
            const newIds = values.filter((valueId) => !existing.has(valueId));
            if (newIds.length) {
                const { product_feature_values } = await PrestashopOffersApiClient.getEditableFeatureValues(baseUrl, apiKey, shopId, id, newIds);
                if (newIds.some((valueId) => !product_feature_values.some(
                    (value) => value.id === valueId && value.id_feature === id && !value.custom,
                ))) {
                    throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Wybrana wartość nie należy do tej cechy lub nie jest dostępna w sklepie.');
                }
            }
            if (existing.size === values.length && values.every((value) => existing.has(value))) requestedFeatures.delete(id);
        }));
        const fields: Record<string, string> = {};
        const translations: Record<string, string> = {};
        let languageId = getListingLanguage(product.name);
        if (input.reference !== undefined && input.reference !== (product.reference ?? '')) fields.reference = input.reference;
        if (input.ean !== undefined && input.ean !== (product.ean13 ?? '')) fields.ean13 = input.ean;
        const grossPrice = input.grossPrice === undefined ? undefined : new Prisma.Decimal(input.grossPrice).toFixed(2);
        if (grossPrice !== undefined && grossPrice !== getPrestashopGrossPrice(product.price)) {
            fields.price = getPrestashopNetPrice(grossPrice);
        }
        if (input.title !== undefined && input.title !== getPrestashopTranslation(product.name, languageId)) translations.name = input.title;
        for (const [field, next, current] of [
            ['description_short', input.summary, product.description_short],
            ['description', input.description, product.description],
        ] as const) {
            if (next === undefined) continue;
            const html = sanitizeListingHtml(next, true);
            if (html !== sanitizeListingHtml(getPrestashopTranslation(current, languageId), true)) translations[field] = html;
        }
        if (Object.keys(translations).length && !languageId) {
            const { languages } = await PrestashopOffersApiClient.getActiveLanguages(baseUrl, apiKey, shopId);
            if (languages.length !== 1) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nie udało się ustalić języka opisu w tym sklepie.');
            }
            languageId = languages[0].id;
        }
        const stockId = simpleStockId(product);
        let quantity: number | undefined;
        if (input.quantity !== undefined) {
            if (!stockId) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, hasVariants(product)
                ? 'Stan produktu z wariantami należy zmieniać na poziomie wariantów.'
                : 'Nie znaleziono stanu magazynowego tej oferty.');
            const { stock_available } = await PrestashopOffersApiClient.getStock(baseUrl, apiKey, shopId, stockId);
            if (stock_available.id_product !== product.id || stock_available.id_product_attribute !== '0') {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nie znaleziono stanu magazynowego tej oferty.');
            }
            if (stock_available.quantity !== input.quantity) quantity = input.quantity;
        }
        const currentCategoryIds = (product.associations?.categories ?? []).map(({ id }) => id);
        const categories = categoryId && !currentCategoryIds.includes(categoryId)
            ? [...new Set([...currentCategoryIds, product.id_category_default, categoryId].filter((id) => id !== '0'))]
            : undefined;
        // PrestaShop replaces the feature association, so keep the latest values of fields not being edited.
        const updatedFeatures = requestedFeatures.size ? [
            ...currentFeatures.filter(({ id }) => !requestedFeatures.has(id)),
            ...[...requestedFeatures].flatMap(([id, values]) => values.map((value) => ({ id, id_feature_value: value }))),
        ] : undefined;
        const productChanged = Boolean(coverImageId || categoryId || requestedFeatures.size || Object.keys(fields).length || Object.keys(translations).length);
        if (productChanged) {
            await PrestashopOffersApiClient.updateOffer(baseUrl, apiKey, shopId, externalId, {
                categoryId, categories, features: updatedFeatures, fields, translations, languageId, coverImageId,
            });
            const saved = await PrestashopOffersApiClient.getOfferForEdit(baseUrl, apiKey, shopId, externalId);
            const savedFeatures = saved.associations?.product_features ?? [];
            const fieldsConfirmed = (fields.reference === undefined || fields.reference === (saved.reference ?? '')) &&
                (fields.ean13 === undefined || fields.ean13 === (saved.ean13 ?? '')) &&
                (fields.price === undefined || getPrestashopGrossPrice(saved.price) === grossPrice);
            const textConfirmed =
                (translations.name === undefined || translations.name === getPrestashopTranslation(saved.name, languageId)) &&
                (translations.description_short === undefined || translations.description_short === sanitizeListingHtml(getPrestashopTranslation(saved.description_short, languageId), true)) &&
                (translations.description === undefined || translations.description === sanitizeListingHtml(getPrestashopTranslation(saved.description, languageId), true));
            if (!fieldsConfirmed || !textConfirmed || (categoryId && saved.id_category_default !== categoryId) ||
                (coverImageId && saved.id_default_image !== coverImageId) || [...requestedFeatures].some(([id, values]) => {
                const actualValues = new Set(savedFeatures.filter((feature) => feature.id === id).map((feature) => feature.id_feature_value));
                return actualValues.size !== values.length || values.some((value) => !actualValues.has(value));
            })) {
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'PrestaShop nie potwierdził wszystkich danych oferty. Sprawdź podgląd przed ponownym zapisem.');
            }
        }
        if (stockId && quantity !== undefined) {
            try {
                await PrestashopOffersApiClient.updateStock(baseUrl, apiKey, shopId, stockId, quantity);
                const { stock_available } = await PrestashopOffersApiClient.getStock(baseUrl, apiKey, shopId, stockId);
                if (stock_available.id_product !== product.id || stock_available.id_product_attribute !== '0' || stock_available.quantity !== quantity) {
                    throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'PrestaShop nie potwierdził zmiany stanu.');
                }
            } catch (error) {
                if (!productChanged) throw error;
                const reason = error instanceof AppError ? error.message : 'Sprawdź połączenie ze sklepem.';
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, `Dane oferty zapisano, ale nie udało się potwierdzić stanu. ${reason}`);
            }
        }
    }

    async updateListingImage(context: MarketplaceConnectionContext, externalId: string, change: { file: UploadedFile } | { imageId: string }): Promise<MarketplaceListingImages> {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const before = listingImages(await PrestashopOffersApiClient.getOfferForEdit(baseUrl, apiKey, shopId, externalId), baseUrl);
        if ('file' in change) {
            await PrestashopOffersApiClient.uploadImage(baseUrl, apiKey, shopId, externalId, change.file);
        } else {
            if (!before.images.some(({ id }) => id === change.imageId)) return before;
            await PrestashopOffersApiClient.deleteImage(baseUrl, apiKey, shopId, externalId, change.imageId);
        }
        const after = listingImages(await PrestashopOffersApiClient.getOfferForEdit(baseUrl, apiKey, shopId, externalId), baseUrl);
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
