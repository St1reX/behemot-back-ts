import { createHash } from 'node:crypto';
import { AppError, ErrorNames } from '../../../../../../errors/errorHandler';
import type { ErliParameterUpdate } from '../../../types/offers.request.types';
import type { ErliListingEditOptions, ErliListingParameter } from '../../../types/offers.response.types';
import { ErliOffersApiClient } from '../erliOffers.apiClient';
import { ErliExternalAttributesSchema, type ErliExternalAttribute, type ErliOfferDetails } from '../erliOffers.schema';

type ErliCategoryData = Awaited<ReturnType<typeof ErliOffersApiClient.getCategoryAttributes>>;

export function mapErliCategoryAttributeDefinition(
    definition: ErliCategoryData['attributes'][number],
    dictionary?: ErliCategoryData['dictionaries'][number],
) {
    const limit = Math.max(1, Math.min(200, definition.maxValues ?? 1));
    return {
        id: String(definition.id), name: definition.name, type: definition.type, unit: definition.unit ?? null,
        required: definition.required === true,
        dictionary: dictionary?.valueIds?.map((id, index) => ({ id, value: dictionary.values?.[index] ?? id })) ?? [],
        restrictions: {
            multipleChoices: limit > 1, allowedNumberOfValues: limit, maxLength: 2000, range: definition.type === 'range',
            min: definition.min, max: definition.max, precision: definition.precision,
        },
    };
}

function invalid(message: string): never {
    throw new AppError(ErrorNames.VALIDATION_ERROR, 422, message);
}

export function getErliOfferCategory(offer: ErliOfferDetails) {
    const path = offer.categories.find((category) => category.length > 0) ?? [];
    return path[path.length - 1];
}

function readExternalAttributes(offer: ErliOfferDetails) {
    const parsed = ErliExternalAttributesSchema.safeParse(offer.externalAttributes);
    if (!parsed.success) invalid('ERLI nie zwróciło kompletnych danych parametrów tej oferty.');
    return (parsed.data ?? []).map((attribute, index) => ({ ...attribute, index: attribute.index ?? index }));
}

export async function loadErliCategoryParameters(baseUrl: string, apiKey: string, offer: ErliOfferDetails) {
    const category = getErliOfferCategory(offer);
    const categoryId = Number(category?.id);
    if (!category || !Number.isSafeInteger(categoryId) || categoryId <= 0) {
        invalid('Oferta nie ma przypisanej kategorii ERLI.');
    }

    const externalAttributes = readExternalAttributes(offer);
    const version = createHash('sha256').update(JSON.stringify([
        category.id, externalAttributes, offer.attributes, offer.externalVariantGroup,
    ])).digest('hex');
    const { attributes, dictionaries } = await ErliOffersApiClient.getCategoryAttributes(baseUrl, apiKey, categoryId);
    const currentAttributes = new Map(offer.attributes.map((attribute) => [attribute.id, attribute]));
    const dictionaryById = new Map(dictionaries.map((dictionary) => [dictionary.id, dictionary]));
    const variant = offer.externalVariantGroup;
    const fields: ErliListingParameter[] = attributes.map((definition) => {
        const id = String(definition.id);
        const current = currentAttributes.get(id);
        const marketplaceAttributes = externalAttributes.filter((attribute) => attribute.source === 'marketplace' && attribute.id === id);
        const explicit = marketplaceAttributes[0];
        const sharedIndex = explicit && externalAttributes.some((attribute) => attribute !== explicit && attribute.index === explicit.index);
        const variantAttribute = variant && (variant.source === 'marketplace'
            ? variant.attributes.includes(definition.id)
            : explicit ? variant.attributes.includes(explicit.index) : definition.variantable);
        const values = current?.values;
        const field = mapErliCategoryAttributeDefinition(definition, dictionaryById.get(definition.id));
        let value: ErliListingParameter['value'] = null;
        if (definition.type === 'dictionary') {
            const ids = explicit?.type === 'dictionary' ? explicit.values.map((entry) => entry.id) : current?.valueIds;
            if (ids?.length) value = { valuesIds: ids };
        } else if (definition.type === 'range') {
            const range = explicit?.type === 'range' ? explicit.values : values;
            if (range && !Array.isArray(range)) value = { rangeValue: { from: String(range.from), to: String(range.to) } };
        } else {
            const entries = explicit?.type === definition.type ? explicit.values : values;
            if (Array.isArray(entries) && entries.length) value = { values: entries.map(String) };
        }

        return {
            ...field, value,
            editable: !offer.frozen?.externalAttributes && marketplaceAttributes.length <= 1
                && !variantAttribute && !(variant && definition.sameValueForcedOnVariants)
                && (definition.type !== 'dictionary' || field.dictionary.length > 0),
            clearable: !definition.required && Boolean(explicit) && !sharedIndex,
            displayValue: Array.isArray(values) ? values.join(', ') : values ? `${values.from} – ${values.to}` : '',
        };
    });
    const options: NonNullable<ErliListingEditOptions['categoryParameters']> = { category, version, fields };
    return { options, externalAttributes };
}

function parameterNumber(field: ErliListingParameter, input: string) {
    const text = input.trim().replace(',', '.');
    const number = Number(text);
    const { min = -2_000_000_000, max = 2_000_000_000, precision } = field.restrictions;
    const decimals = text.split('.')[1]?.replace(/0+$/, '').length ?? 0;
    if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) || !Number.isFinite(number)
        || number < Math.max(min, -2_000_000_000) || number > Math.min(max, 2_000_000_000)
        || (precision !== undefined && decimals > precision)) {
        invalid(`Parametr „${field.name}” ma nieprawidłową wartość liczbową.`);
    }
    return number;
}

export async function buildErliParameterPatch(baseUrl: string, apiKey: string, offer: ErliOfferDetails, update: ErliParameterUpdate) {
    const { options, externalAttributes } = await loadErliCategoryParameters(baseUrl, apiKey, offer);
    const fields = new Map(options.fields.map((field) => [field.id, field]));
    const parameterNames = Object.fromEntries(update.changes.map(({ id }) => [id, fields.get(id)?.name ?? id]));
    if (update.categoryId === options.category.id && update.version !== options.version && update.changes.every(({ id, value }) => {
        const field = fields.get(id);
        return field && JSON.stringify(field.value) === JSON.stringify(value);
    })) return { externalAttributes, parameterNames };
    if (update.categoryId !== options.category.id || update.version !== options.version) {
        invalid('Kategoria lub parametry oferty zmieniły się w ERLI. Otwórz edytor ponownie.');
    }
    const changes = new Map<string, ErliExternalAttribute | null>();
    const usedIndexes = new Set(externalAttributes.map(({ index }) => index));
    if (offer.externalVariantGroup?.source !== 'marketplace') {
        for (const index of offer.externalVariantGroup?.attributes ?? []) {
            if (typeof index === 'number') usedIndexes.add(index);
        }
    }

    for (const { id, value } of update.changes) {
        const field = fields.get(id);
        if (!field?.editable || changes.has(id)) invalid('Przekazano powtórzony lub niedostępny parametr kategorii ERLI.');
        if (!value) {
            if (!field.clearable) invalid(`Parametru „${field.name}” nie można usunąć.`);
            changes.set(id, null);
            continue;
        }

        const existing = externalAttributes.find((attribute) => attribute.source === 'marketplace' && attribute.id === id);
        let index = existing?.index ?? 0;
        if (!existing) {
            while (usedIndexes.has(index)) index++;
            usedIndexes.add(index);
        }
        const base = { source: 'marketplace' as const, id, index };
        if (field.type === 'dictionary' && 'valuesIds' in value) {
            const validIds = new Set(field.dictionary.map((choice) => choice.id));
            const currentIds = new Set(field.value && 'valuesIds' in field.value ? field.value.valuesIds : []);
            if (value.valuesIds.some((choice) => !validIds.has(choice) && !currentIds.has(choice))) {
                invalid(`Wybierz wartość parametru „${field.name}” ze słownika ERLI.`);
            }
            if (value.valuesIds.length > field.restrictions.allowedNumberOfValues || new Set(value.valuesIds).size !== value.valuesIds.length) {
                invalid(`Parametr „${field.name}” ma nieprawidłową liczbę wartości.`);
            }
            changes.set(id, { ...base, type: 'dictionary', values: value.valuesIds.map((choice) => ({ id: choice })) });
        } else if (field.type === 'range' && 'rangeValue' in value) {
            const from = parameterNumber(field, value.rangeValue.from);
            const to = parameterNumber(field, value.rangeValue.to);
            if (from > to) invalid(`Początek zakresu parametru „${field.name}” przekracza jego koniec.`);
            changes.set(id, { ...base, type: 'range', values: { from, to }, unit: field.unit ?? undefined });
        } else if ((field.type === 'number' || field.type === 'string') && 'values' in value) {
            if (value.values.length > field.restrictions.allowedNumberOfValues || value.values.some((entry) => !entry.trim())) {
                invalid(`Parametr „${field.name}” ma nieprawidłową liczbę wartości.`);
            }
            if (field.type === 'number') {
                const values = value.values.map((entry) => parameterNumber(field, entry));
                if (new Set(values).size !== values.length) invalid(`Parametr „${field.name}” zawiera powtórzone wartości.`);
                changes.set(id, { ...base, type: 'number', values, unit: field.unit ?? undefined });
            } else {
                const values = value.values.map((entry) => entry.trim());
                if (new Set(values).size !== values.length) invalid(`Parametr „${field.name}” zawiera powtórzone wartości.`);
                changes.set(id, { ...base, type: 'string', values });
            }
        } else {
            invalid(`Przekazano nieprawidłowy typ parametru „${field.name}”.`);
        }
    }

    const merged = externalAttributes.flatMap<ErliExternalAttribute>((attribute) => {
        if (attribute.source !== 'marketplace' || !changes.has(attribute.id)) return [attribute];
        const replacement = changes.get(attribute.id);
        changes.delete(attribute.id);
        return replacement ? [replacement] : [];
    });
    for (const attribute of changes.values()) {
        if (attribute) merged.push(attribute);
    }
    return { externalAttributes: merged, parameterNames };
}
