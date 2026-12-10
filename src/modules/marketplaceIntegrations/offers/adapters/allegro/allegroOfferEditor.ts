import { createHash } from 'node:crypto';
import sanitizeHtml from 'sanitize-html';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { AllegroParameterValue, MarketplaceListingUpdate } from '../../schemas/offers.schema';
import { AllegroOffersApiClient } from './allegroOffers.apiClient';
import type { AllegroOfferDetails } from './allegroOffers.schema';

type Parameter = NonNullable<AllegroOfferDetails['parameters']>[number];
type ParameterDefinition = Awaited<ReturnType<typeof AllegroOffersApiClient.getCategoryParameters>>['parameters'][number];
type CatalogProduct = Awaited<ReturnType<typeof AllegroOffersApiClient.getCatalogProduct>>;
type ParameterChange = NonNullable<NonNullable<MarketplaceListingUpdate['allegro']>['parameters']>[number];

function catalogCategories(product: CatalogProduct) {
    return [product.category, ...(product.category.similar ?? [])].map(({ id, path }) => ({
        id, name: path?.at(-1)?.name ?? null,
    }));
}

export function mapAllegroListingImages(offer: AllegroOfferDetails) {
    const images = [...new Set(offer.images ?? [])].map((url) => ({
        id: createHash('sha256').update(url).digest('hex'),
        url,
    }));
    return { images, coverImageId: images[0]?.id ?? null };
}

function parameterValue(parameter: Parameter): AllegroParameterValue {
    return {
        ...(parameter.values?.length && { values: parameter.values }),
        ...(parameter.valuesIds?.length && { valuesIds: parameter.valuesIds }),
        ...(parameter.rangeValue && { rangeValue: parameter.rangeValue }),
    };
}

function canEditParameter(definition: ParameterDefinition, parameter?: Parameter, catalog?: CatalogProduct | null) {
    const catalogOptions = catalog?.parameters.find(({ id }) => id === definition.id)?.options;
    return ['dictionary', 'integer', 'float', 'string'].includes(definition.type)
        && !parameter?.options?.isTrusted
        && catalog !== null
        && !catalogOptions?.identifiesProduct
        && !catalogOptions?.isTrusted;
}

function getCustomValueId(definition?: ParameterDefinition) {
    return definition?.options.customValuesEnabled ? definition.options.ambiguousValueId ?? null : null;
}

export async function loadAllegroEditorOptions(baseUrl: string, token: string, offer: AllegroOfferDetails) {
    const [category, categoryParameters, ...catalogProducts] = await Promise.all([
        AllegroOffersApiClient.getCategory(baseUrl, token, offer.category.id).catch(() => null),
        AllegroOffersApiClient.getCategoryParameters(baseUrl, token, offer.category.id).catch(() => null),
        ...(offer.productSet ?? []).map(({ product }) => product.id
            ? AllegroOffersApiClient.getCatalogProduct(baseUrl, token, product.id).catch(() => null)
            : Promise.resolve(null)),
    ] as const);
    const definitions = categoryParameters?.parameters ?? [];
    const mainProduct = catalogProducts[0];
    const categoryOptions = mainProduct ? await Promise.all(catalogCategories(mainProduct)
        .filter(({ id }) => id !== offer.category.id)
        .map(async (option) => option.name ? option :
            await AllegroOffersApiClient.getCategory(baseUrl, token, option.id).catch(() => option))) : [];
    const productDefinitions = await Promise.all(catalogProducts.map(async (product, index) => {
        if (!product || index === 0 || product.category.id === offer.category.id) return definitions;
        const category = await AllegroOffersApiClient.getCategoryParameters(baseUrl, token, product.category.id).catch(() => null);
        return category?.parameters ?? [];
    }));
    const warnings: string[] = [];
    if (!categoryParameters) warnings.push('Nie udało się pobrać definicji parametrów kategorii. Możesz edytować pozostałe dane.');
    if (catalogProducts.some((product) => !product)) warnings.push('Dla części zestawu nie udało się potwierdzić danych w Katalogu Allegro.');
    return {
        ...mapAllegroListingImages(offer),
        title: offer.name,
        reference: offer.external?.id ?? '',
        price: offer.sellingMode?.price ?? null,
        quantity: offer.stock?.available ?? null,
        category: { id: offer.category.id, name: category?.name ?? null },
        categoryOptions,
        description: offer.description?.sections ?? [],
        warnings,
        parameterGroups: [
            {
                label: 'Parametry oferty',
                productIndex: null,
                productId: null,
                parameters: mapEditorParameters(definitions.filter(({ options }) => !options.describesProduct), offer.parameters ?? []),
            },
            ...(offer.productSet ?? []).map(({ product }, index, products) => ({
                label: products.length === 1 ? 'Parametry produktu' : `Parametry produktu ${index + 1}`,
                productIndex: index,
                productId: product.id ?? null,
                parameters: mapEditorParameters(
                    productDefinitions[index].filter(({ options }) => options.describesProduct), product.parameters ?? [], catalogProducts[index] ?? null,
                ),
            })),
        ],
    };
}

function mapEditorParameters(definitions: ParameterDefinition[], parameters: Parameter[], catalog?: CatalogProduct | null) {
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

    return [...fields, ...[...existing.values()].map((parameter): typeof fields[number] => ({
        id: parameter.id, name: parameter.name, type: '', required: false, unit: null,
        requiredIf: null, displayedIf: null, dependsOnParameterId: null,
        value: parameterValue(parameter), displayValue: formatParameter(parameter), editable: false,
        dictionary: [], customValueId: null, restrictions: {},
    }))];
}

function formatParameter(parameter?: Parameter) {
    if (parameter?.rangeValue) return `${parameter.rangeValue.from} – ${parameter.rangeValue.to}`;
    return (parameter?.values?.length ? parameter.values : parameter?.valuesIds ?? []).join(', ');
}

function invalid(message: string): never {
    throw new AppError(ErrorNames.VALIDATION_ERROR, 422, message);
}

function mergeParameters(
    parameters: Parameter[], definitions: ParameterDefinition[], changes: ParameterChange[], catalog?: CatalogProduct,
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
            invalid(`Parametru ${definition?.name ?? parameter?.name ?? id} nie można edytować w tej ofercie.`);
        }
        if (value) merged.set(id, { id, ...validateParameterValue(definition, value) });
        else merged.delete(id);
    }
    return [...merged.values()];
}

function validateParameterValue(definition: ParameterDefinition, value: AllegroParameterValue) {
    const error = () => invalid(`Sprawdź wartość parametru „${definition.name}”.`);
    const { values, valuesIds, rangeValue } = value;
    const restrictions = definition.restrictions ?? {};
    if (definition.type === 'dictionary') {
        if (!valuesIds?.length || rangeValue || new Set(valuesIds).size !== valuesIds.length
            || (!restrictions.multipleChoices && valuesIds.length > 1)
            || valuesIds.some((id) => !definition.dictionary?.some((option) => option.id === id))) return error();
        const customValueId = getCustomValueId(definition);
        const custom = customValueId !== null && valuesIds.includes(customValueId);
        if (custom ? values?.length !== 1 || !values[0].trim() : Boolean(values?.length)) return error();
        return { valuesIds, ...(custom && { values }) };
    }

    if (valuesIds?.length) return error();
    if (definition.type === 'string') {
        if (!values?.length || rangeValue || values.length > (restrictions.allowedNumberOfValues ?? 1)
            || values.some((entry) => entry.trim().length < (restrictions.minLength ?? 1)
                || entry.length > (restrictions.maxLength ?? Infinity))) return error();
        return { values };
    }

    const numericValues = rangeValue ? [rangeValue.from, rangeValue.to] : values;
    if (Boolean(rangeValue) !== Boolean(restrictions.range) || !numericValues?.length
        || (rangeValue ? Boolean(values?.length) : numericValues.length !== 1)) return error();
    const normalized = numericValues.map((entry) => entry.trim().replace(',', '.'));
    const pattern = definition.type === 'integer' ? /^-?\d+$/ : /^-?\d+(?:\.\d+)?$/;
    if (normalized.some((entry) => !pattern.test(entry) || !Number.isFinite(Number(entry))
        || Number(entry) < (restrictions.min ?? -Infinity) || Number(entry) > (restrictions.max ?? Infinity)
        || (entry.split('.')[1]?.length ?? 0) > (restrictions.precision ?? Infinity))
        || (rangeValue && Number(normalized[0]) > Number(normalized[1]))) return error();
    return rangeValue ? { rangeValue: { from: normalized[0], to: normalized[1] } } : { values: normalized };
}

export async function buildAllegroOfferPatch(baseUrl: string, token: string, offer: AllegroOfferDetails, input: MarketplaceListingUpdate) {
    const { title, reference, grossPrice, quantity, coverImageId, allegro } = input;
    if (input.categoryId || input.featureValues || input.ean !== undefined || input.summary !== undefined || input.description !== undefined) {
        invalid('Przekazano pola edycji niedostępne dla ofert Allegro.');
    }
    if (title !== undefined && (title.length < 12 || title.length > 75 || title.split(/\s+/).length < 3)) {
        invalid('Nazwa oferty Allegro musi mieć 12–75 znaków i co najmniej trzy słowa.');
    }
    let category: { id: string } | undefined;
    if (allegro?.categoryId && allegro.categoryId !== offer.category.id) {
        if (allegro.parameters?.length) invalid('Zapisz zmianę kategorii przed edycją jej parametrów.');
        const productId = offer.productSet?.[0]?.product.id;
        if (!productId) invalid('Zmiana kategorii wymaga produktu powiązanego z Katalogiem Allegro.');
        const product = await AllegroOffersApiClient.getCatalogProduct(baseUrl, token, productId);
        if (!catalogCategories(product).some(({ id }) => id === allegro.categoryId)) {
            invalid('Wybrana kategoria jest niedostępna dla tego produktu.');
        }
        category = { id: allegro.categoryId };
    }
    const price = offer.sellingMode?.price;
    if (grossPrice !== undefined && (!price || Number(grossPrice) <= 0)) invalid('Podaj dodatnią cenę w walucie oferty.');
    if (quantity !== undefined && (!offer.stock || quantity < 0)) invalid('Podaj nieujemną liczbę sztuk dla tej oferty.');
    const gallery = mapAllegroListingImages(offer).images;
    const selectedCover = coverImageId && gallery.find(({ id }) => id === coverImageId);
    if (coverImageId && !selectedCover) invalid('Wybrane zdjęcie główne nie jest już dostępne.');
    const images = selectedCover ? [selectedCover.url, ...gallery.filter(({ id }) => id !== coverImageId).map(({ url }) => url)] : undefined;
    const description = allegro?.description?.map(({ items }) => ({ items: items.map((item) => {
        if (item.type === 'IMAGE') {
            const existing = offer.description?.sections.some((section) => section.items.some((current) =>
                current.type === 'IMAGE' && current.url === item.url));
            if (!existing && !gallery.some(({ url }) => url === item.url)) invalid('Wybierz zdjęcie opisu z galerii oferty.');
            return item;
        }
        const content = sanitizeHtml(item.content, {
            allowedTags: ['h1', 'h2', 'p', 'b', 'ul', 'ol', 'li'],
            allowedAttributes: {},
            transformTags: { strong: 'b' },
        }).replace(/(<h[12]>)([\s\S]*?)(<\/h[12]>)/g, (_, open: string, text: string, close: string) =>
            open + text.replace(/<\/?b>/g, '') + close);
        if (!sanitizeHtml(content, { allowedTags: [], allowedAttributes: {} }).replace(/&nbsp;/g, ' ').trim()) {
            invalid('Usuń puste sekcje tekstowe z opisu oferty.');
        }
        return { ...item, content };
    }) }));
    if (description && Buffer.byteLength(JSON.stringify({ sections: description })) > 40_000) {
        invalid('Opis oferty przekracza limit 40 000 bajtów.');
    }
    const patch = {
        ...(title !== undefined && { name: title }),
        ...(category && { category }),
        ...(reference !== undefined && { external: reference ? { id: reference } : null }),
        ...(grossPrice !== undefined && price && { sellingMode: { price: { ...price, amount: grossPrice } } }),
        ...(quantity !== undefined && offer.stock && { stock: { ...offer.stock, available: quantity } }),
        ...(images && { images }),
        ...(description && { description: { sections: description } }),
    };
    if (!allegro?.parameters?.length) return patch;

    const changes = allegro.parameters;
    if (allegro.parametersCategoryId !== offer.category.id) invalid('Kategoria oferty uległa zmianie. Otwórz edytor ponownie.');
    if (new Set(changes.map(({ id, productIndex }) => `${productIndex ?? 'offer'}:${id}`)).size !== changes.length) {
        invalid('Każdy parametr może wystąpić tylko raz w żądaniu.');
    }
    const productSet = offer.productSet ?? [];
    if (changes.some(({ productIndex, productId }) => productIndex === undefined
        ? Boolean(productId) : !productId || productSet[productIndex]?.product.id !== productId)) {
        invalid('Zestaw produktów w ofercie uległ zmianie lub nie ma powiązania z Katalogiem Allegro.');
    }
    const { parameters: definitions } = await AllegroOffersApiClient.getCategoryParameters(baseUrl, token, offer.category.id);
    const offerChanges = changes.filter(({ productIndex }) => productIndex === undefined);
    const offerParameters = offerChanges.length ? mergeParameters(
        offer.parameters ?? [], definitions.filter(({ options }) => !options.describesProduct), offerChanges,
    ) : undefined;
    if (changes.length === offerChanges.length) return { ...patch, parameters: offerParameters };

    const updatedProducts = await Promise.all(productSet.map(async ({ product, responsiblePerson, responsibleProducer, composition, ...item }, index) => {
        const productChanges = changes.filter(({ productIndex }) => productIndex === index);
        if (!product.id) invalid('Każdy produkt zestawu musi być powiązany z Katalogiem Allegro.');
        const catalogProduct = productChanges.length || index > 0
            ? await AllegroOffersApiClient.getCatalogProduct(baseUrl, token, product.id) : undefined;
        const productCategoryId = index > 0 ? catalogProduct?.category.id : undefined;
        const categoryDefinitions = productCategoryId && productCategoryId !== offer.category.id
            ? (await AllegroOffersApiClient.getCategoryParameters(baseUrl, token, productCategoryId)).parameters : definitions;
        const productDefinitions = categoryDefinitions.filter(({ options }) => options.describesProduct);
        return {
            ...item,
            ...(responsiblePerson && { responsiblePerson }),
            ...(responsibleProducer && { responsibleProducer: { type: 'ID', id: responsibleProducer.id } }),
            ...(composition?.mode === 'MANUAL' && composition.components && { composition: { components: composition.components } }),
            product: {
                id: product.id,
                // Keep the offer gallery supplied below without fetching new images from the catalog.
                images: [],
                parameters: mergeParameters(product.parameters ?? [], productDefinitions, productChanges, catalogProduct),
            },
        };
    }));
    return {
        name: offer.name,
        category: offer.category,
        images: offer.images ?? [],
        description: offer.description ?? { sections: [] },
        ...patch,
        ...(offerParameters && { parameters: offerParameters }),
        productSet: updatedProducts,
    };
}
