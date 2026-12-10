import { sanitizeListingHtml } from '../../../../productListingTemplate/utils/rendering/listingHtml';
import type { MarketplaceListingDetails, PrestashopListingEditFeatures, PrestashopListingEditOptions, MarketplaceListingImages, MarketplaceListingOption, MarketplaceListingPreview } from '../../types/offers.response.types';
import type {
    PrestashopCategoryForEdit, PrestashopEditableFeatureValue, PrestashopFeatureValue,
    PrestashopLocalizedText, PrestashopOfferDetails, PrestashopOfferForEdit,
} from './prestashopOffers.schema';
import { getPrestashopGrossPrice, getPrestashopTranslation } from './prestashopOffers.utils';

export function mapPrestashopPublicationStatus(product: Pick<PrestashopOfferDetails, 'active' | 'state'>) {
    return product.active && product.state ? 'ACTIVE' : 'INACTIVE';
}

function getPrestashopOfferImages(baseUrl: string, images: { id: string }[], coverId?: string | null) {
    return [...images].sort((left, right) => Number(right.id === coverId) - Number(left.id === coverId))
        .map(({ id }) => ({ id, url: new URL(`../img/p/${id.split('').join('/')}/${id}.jpg`, baseUrl).toString() }));
}

export function mapPrestashopListingImages(product: PrestashopOfferForEdit, baseUrl: string): MarketplaceListingImages {
    const images = getPrestashopOfferImages(baseUrl, product.associations?.images ?? [], product.id_default_image);
    return { images, coverImageId: images.find(({ id }) => id === product.id_default_image)?.id ?? null };
}

export function mapPrestashopListingEditOptions(product: PrestashopOfferForEdit, baseUrl: string, options: {
    languageId?: string;
    quantity: number | null;
    warnings: string[];
}): PrestashopListingEditOptions {
    const text = (value: PrestashopLocalizedText | null | undefined) => getPrestashopTranslation(value, options.languageId);
    return {
        ...mapPrestashopListingImages(product, baseUrl),
        title: text(product.name),
        reference: product.reference ?? '',
        ean: product.ean13 ?? '',
        summary: sanitizeListingHtml(text(product.description_short), true),
        description: sanitizeListingHtml(text(product.description), true),
        grossPrice: getPrestashopGrossPrice(product.price),
        quantity: options.quantity,
        categoryId: product.id_category_default === '0' ? null : product.id_category_default,
        languageId: options.languageId ?? null,
        warnings: options.warnings,
    };
}

function optionName(value: PrestashopLocalizedText, languageId?: string) {
    return getPrestashopTranslation(value, languageId).trim() ||
        (Array.isArray(value) ? value.find(({ value: translation }) => translation.trim())?.value.trim() : null) || null;
}

function sortByName(left: MarketplaceListingOption, right: MarketplaceListingOption) {
    return (left.name ?? '').localeCompare(right.name ?? '', 'pl');
}

export function mapPrestashopCategoryOptions(categories: PrestashopCategoryForEdit[], languageId?: string): MarketplaceListingOption[] {
    const categoriesById = new Map(categories.map((category) => [category.id, category]));
    return categories.flatMap((category) => {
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
            .map((part) => optionName(part.name, languageId)).filter(Boolean);
        return [{ id: category.id, name: names.join(' › ') || null }];
    }).sort(sortByName);
}

export function mapPrestashopFeatureOptions(product: PrestashopOfferForEdit, options: {
    languageId?: string;
    features: { id: string | null; name: string; values: PrestashopEditableFeatureValue[] }[];
    assignedValues: PrestashopFeatureValue[];
    warnings: string[];
}): PrestashopListingEditFeatures {
    const assignedFeatures = product.associations?.product_features ?? [];
    const features = options.features.flatMap(({ id, name, values }) => {
        if (id === null) return [];
        const valueIds = [...new Set(assignedFeatures
            .filter((feature) => feature.id === id).map((feature) => feature.id_feature_value))];
        const valuesById = new Map<string, { id: string; name: string | null }>();
        for (const value of options.assignedValues) {
            if (valueIds.includes(value.id)) valuesById.set(value.id, { id: value.id, name: optionName(value.value, options.languageId) });
        }
        for (const value of values) {
            if (value.id_feature === id && (!value.custom || valueIds.includes(value.id))) {
                valuesById.set(value.id, { id: value.id, name: optionName(value.value, options.languageId) });
            }
        }
        return [{ id, name, valueIds, values: [...valuesById.values()].sort(sortByName) }];
    });

    return {
        features,
        unavailableFeatures: options.features.filter(({ id }) => id === null).map(({ name }) => name),
        warnings: options.warnings,
    };
}

export function mapPrestashopOfferPreview(product: PrestashopOfferDetails, baseUrl: string, languageId: string | undefined, quantity: number | null): MarketplaceListingPreview {
    return {
        title: getPrestashopTranslation(product.name, languageId),
        externalReference: product.reference ?? null,
        publicationStatus: mapPrestashopPublicationStatus(product),
        price: { amount: getPrestashopGrossPrice(product.price), currency: null, label: 'Cena brutto' },
        stock: quantity === null ? null : { available: quantity, unit: 'UNIT' },
        images: getPrestashopOfferImages(baseUrl, product.associations?.images ?? [], product.id_default_image).map(({ url }) => url),
    };
}

export function mapPrestashopOfferDetails(product: PrestashopOfferDetails, baseUrl: string, context: {
    languageId?: string;
    categoryName: string | null;
    quantity: number | null;
    featureNames: Map<string, string>;
    featureValues: Map<string, string>;
    messages: MarketplaceListingDetails['messages'];
}): MarketplaceListingDetails {
    const text = (value: PrestashopLocalizedText | null | undefined) => getPrestashopTranslation(value, context.languageId);
    const summary = text(product.description_short);
    const description = text(product.description);
    const parameters = (product.associations?.product_features ?? []).map((feature) => ({
        name: context.featureNames.get(feature.id) || `Cecha #${feature.id}`,
        values: [context.featureValues.get(feature.id_feature_value) || `Wartość #${feature.id_feature_value}`],
    }));
    const fields = [
        { label: 'EAN', value: product.ean13 ?? '' },
        { label: 'Producent', value: product.manufacturer_name ?? '' },
        { label: 'Język podglądu (ID PrestaShop)', value: context.languageId ?? '' },
    ].filter((field) => field.value !== '');

    return {
        ...mapPrestashopOfferPreview(product, baseUrl, context.languageId, context.quantity),
        externalId: product.id,
        category: product.id_category_default !== '0' ? { id: product.id_category_default, name: context.categoryName } : null,
        summary: summary.trim() ? [{ items: [{ type: 'TEXT', content: sanitizeListingHtml(summary, true) }] }] : [],
        description: description.trim() ? [{ items: [{ type: 'TEXT', content: sanitizeListingHtml(description, true) }] }] : [],
        parameterGroups: parameters.length > 0 ? [{ title: 'Cechy produktu', parameters }] : [],
        informationGroups: fields.length > 0 ? [{ title: 'Dane PrestaShop', fields }] : [],
        messages: context.messages,
    };
}
