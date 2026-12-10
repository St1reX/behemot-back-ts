import { Prisma } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../../../errors/errorHandler';
import type { UploadedFile } from '../../../../../../types/upload.types';
import { sanitizeListingHtml } from '../../../../../productListingTemplate/utils/rendering/listingHtml';
import type { MarketplaceListingUpdate } from '../../../types/offers.request.types';
import type { MarketplaceListingImages } from '../../../types/offers.response.types';
import { mapPrestashopListingImages } from '../prestashopOffers.mapper';
import { preparePrestashopFeatureChanges } from './prestashopOfferFeatures';
import { PrestashopOffersApiClient, type PrestashopOfferChanges, type PrestashopOfferConnection } from '../prestashopOffers.apiClient';
import type { PrestashopOfferForEdit } from '../prestashopOffers.schema';
import { getListingLanguage, getPrestashopBaseStockId, getPrestashopGrossPrice, getPrestashopNetPrice, getPrestashopTranslation } from '../prestashopOffers.utils';

export async function updatePrestashopListing(connection: PrestashopOfferConnection, externalId: string, input: MarketplaceListingUpdate): Promise<void> {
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

    const changedFeatures = await preparePrestashopFeatureChanges(connection, product, catalogue?.product_features ?? [], requestedFeatures);
    const changes = preparePrestashopOfferUpdate(product, input, changedFeatures, getListingLanguage(product.name));
    if (changes && Object.keys(changes.translations).length && !changes.languageId) {
        const { languages } = await PrestashopOffersApiClient.getActiveLanguages(baseUrl, apiKey, shopId);
        if (languages.length !== 1) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nie udało się ustalić języka opisu w tym sklepie.');
        }
        changes.languageId = languages[0].id;
    }
    const stockId = getPrestashopBaseStockId(product);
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
            await updateAndConfirmStock(connection, product.id, stockId, quantity);
        } catch (error) {
            if (!changes) throw error;
            const reason = error instanceof AppError ? error.message : 'Sprawdź połączenie ze sklepem.';
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, `Dane oferty zapisano, ale nie udało się potwierdzić stanu. ${reason}`);
        }
    }
}

export async function updatePrestashopListingImage(
    { baseUrl, apiKey, shopId }: PrestashopOfferConnection,
    externalId: string,
    change: { file: UploadedFile } | { imageId: string },
): Promise<MarketplaceListingImages> {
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

async function updateAndConfirmStock(
    { baseUrl, apiKey, shopId }: PrestashopOfferConnection,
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
