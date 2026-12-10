import { AppError, ErrorNames } from '../../../../../../errors/errorHandler';
import type { AllegroParameterChange, AllegroParameterValue } from '../../../types/offers.request.types';
import type { AllegroListingParameter } from '../../../types/offers.response.types';
import type { AllegroCatalogProduct, AllegroCategoryParameter, AllegroOfferParameter } from '../allegroOffers.schema';

function parameterValue(parameter: AllegroOfferParameter): AllegroParameterValue {
    return {
        ...(parameter.values?.length && { values: parameter.values }),
        ...(parameter.valuesIds?.length && { valuesIds: parameter.valuesIds }),
        ...(parameter.rangeValue && { rangeValue: parameter.rangeValue }),
    };
}

function canEditParameter(definition: AllegroCategoryParameter, parameter?: AllegroOfferParameter, catalog?: AllegroCatalogProduct | null) {
    const catalogOptions = catalog?.parameters.find(({ id }) => id === definition.id)?.options;
    return ['dictionary', 'integer', 'float', 'string'].includes(definition.type)
        && !parameter?.options?.isTrusted
        && catalog !== null
        && !catalogOptions?.identifiesProduct
        && !catalogOptions?.isTrusted;
}

function getCustomValueId(definition?: AllegroCategoryParameter) {
    return definition?.options.customValuesEnabled ? definition.options.ambiguousValueId ?? null : null;
}

export function mapAllegroEditorParameters(definitions: AllegroCategoryParameter[], parameters: AllegroOfferParameter[], catalog?: AllegroCatalogProduct | null): AllegroListingParameter[] {
    const existing = new Map(parameters.map((parameter) => [parameter.id, parameter]));
    const fields = definitions.map((definition) => {
        const parameter = existing.get(definition.id);
        existing.delete(definition.id);
        return {
            id: definition.id,
            name: definition.name,
            type: definition.type,
            required: definition.required,
            requiredIf: definition.requiredIf ?? null,
            displayedIf: definition.displayedIf ?? null,
            dependsOnParameterId: definition.options.dependsOnParameterId ?? null,
            unit: definition.unit ?? null,
            value: parameter ? parameterValue(parameter) : null,
            displayValue: formatParameter(parameter),
            editable: canEditParameter(definition, parameter, catalog),
            dictionary: definition.dictionary ?? [],
            customValueId: getCustomValueId(definition),
            restrictions: definition.restrictions ?? {},
        };
    });

    return [...fields, ...[...existing.values()].map((parameter) => ({
        id: parameter.id, name: parameter.name, type: '', required: false, unit: null,
        requiredIf: null, displayedIf: null, dependsOnParameterId: null,
        value: parameterValue(parameter), displayValue: formatParameter(parameter), editable: false,
        dictionary: [], customValueId: null, restrictions: {},
    }))];
}

function formatParameter(parameter?: AllegroOfferParameter) {
    if (parameter?.rangeValue) return `${parameter.rangeValue.from} – ${parameter.rangeValue.to}`;
    return (parameter?.values?.length ? parameter.values : parameter?.valuesIds ?? []).join(', ');
}

export function mergeAllegroParameters(
    parameters: AllegroOfferParameter[], definitions: AllegroCategoryParameter[], changes: AllegroParameterChange[], catalog?: AllegroCatalogProduct,
) {
    const definitionsById = new Map(definitions.map((definition) => [definition.id, definition]));
    const existingById = new Map(parameters.map((parameter) => [parameter.id, parameter]));
    const merged = new Map(parameters.map((parameter) => {
        const { id } = parameter;
        const value = parameterValue(parameter);
        // Allegro returns dictionary labels in "values". Only custom choices need both representations on write.
        const definition = definitionsById.get(id);
        const customValueId = getCustomValueId(definition);
        if (value.valuesIds?.length && definition && (!customValueId || !value.valuesIds.includes(customValueId))) {
            delete value.values;
        }
        return [id, { id, ...value }] as const;
    }));
    for (const { id, value } of changes) {
        const definition = definitionsById.get(id);
        const parameter = existingById.get(id);
        if (!definition || !canEditParameter(definition, parameter, catalog)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, `Parametru ${definition?.name ?? parameter?.name ?? id} nie można edytować w tej ofercie.`);
        }
        if (value) merged.set(id, { id, ...validateParameterValue(definition, value) });
        else merged.delete(id);
    }
    return [...merged.values()];
}

function validateParameterValue(definition: AllegroCategoryParameter, value: AllegroParameterValue) {
    const invalidValue = () => {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, `Sprawdź wartość parametru „${definition.name}”.`);
    };
    const { values, valuesIds, rangeValue } = value;
    const restrictions = definition.restrictions ?? {};
    if (definition.type === 'dictionary') {
        if (!valuesIds?.length || rangeValue || new Set(valuesIds).size !== valuesIds.length
            || (!restrictions.multipleChoices && valuesIds.length > 1)
            || valuesIds.some((id) => !definition.dictionary?.some((option) => option.id === id))) return invalidValue();
        const customValueId = getCustomValueId(definition);
        const custom = customValueId !== null && valuesIds.includes(customValueId);
        if (custom ? values?.length !== 1 || !values[0].trim() : Boolean(values?.length)) return invalidValue();
        return { valuesIds, ...(custom && { values }) };
    }

    if (valuesIds?.length) return invalidValue();
    if (definition.type === 'string') {
        if (!values?.length || rangeValue || values.length > (restrictions.allowedNumberOfValues ?? 1)
            || values.some((entry) => entry.trim().length < (restrictions.minLength ?? 1)
                || entry.length > (restrictions.maxLength ?? Infinity))) return invalidValue();
        return { values };
    }

    const numericValues = rangeValue ? [rangeValue.from, rangeValue.to] : values;
    if (Boolean(rangeValue) !== Boolean(restrictions.range) || !numericValues?.length
        || (rangeValue ? Boolean(values?.length) : numericValues.length !== 1)) return invalidValue();
    const normalized = numericValues.map((entry) => entry.trim().replace(',', '.'));
    const pattern = definition.type === 'integer' ? /^-?\d+$/ : /^-?\d+(?:\.\d+)?$/;
    if (normalized.some((entry) => !pattern.test(entry) || !Number.isFinite(Number(entry))
        || Number(entry) < (restrictions.min ?? -Infinity) || Number(entry) > (restrictions.max ?? Infinity)
        || (entry.split('.')[1]?.length ?? 0) > (restrictions.precision ?? Infinity))
        || (rangeValue && Number(normalized[0]) > Number(normalized[1]))) return invalidValue();
    return rangeValue ? { rangeValue: { from: normalized[0], to: normalized[1] } } : { values: normalized };
}
