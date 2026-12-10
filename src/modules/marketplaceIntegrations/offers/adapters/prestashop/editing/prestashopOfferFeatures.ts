import { AppError, ErrorNames } from '../../../../../../errors/errorHandler';
import type { PrestashopListingEditFeatures } from '../../../types/offers.response.types';
import { mapPrestashopFeatureOptions } from '../prestashopOffers.mapper';
import { PrestashopOffersApiClient, type PrestashopOfferConnection } from '../prestashopOffers.apiClient';
import type { PrestashopFeatureDefinition, PrestashopOfferForEdit } from '../prestashopOffers.schema';
import { getListingLanguage } from '../prestashopOffers.utils';

const editableFeatureNames = ['Marka', 'Model'];

export async function loadPrestashopListingEditFeatures(connection: PrestashopOfferConnection, externalId: string): Promise<PrestashopListingEditFeatures> {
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
        resolveEditableFeatures(connection, catalogue?.product_features ?? [], assigned.map(({ id }) => id)),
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

export async function preparePrestashopFeatureChanges(
    connection: PrestashopOfferConnection,
    product: PrestashopOfferForEdit,
    catalogue: PrestashopFeatureDefinition[],
    requested: [string, string[]][],
) {
    const changes = new Map<string, string[]>();
    if (!requested.length) return changes;
    const { baseUrl, apiKey, shopId } = connection;
    const current = product.associations?.product_features ?? [];
    const matches = await resolveEditableFeatures(connection, catalogue, current.map(({ id }) => id), requested.map(([id]) => id));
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

async function resolveEditableFeatures(
    { baseUrl, apiKey, shopId }: PrestashopOfferConnection,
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
