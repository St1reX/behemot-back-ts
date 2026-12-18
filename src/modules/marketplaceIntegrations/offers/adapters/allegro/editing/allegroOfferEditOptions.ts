import type { AllegroListingEditOptions } from '../../../types/offers.response.types';
import { AllegroOffersApiClient } from '../allegroOffers.apiClient';
import type { AllegroOfferDetails } from '../allegroOffers.schema';
import { mapAllegroCatalogCategories, mapAllegroListingImages } from '../allegroOffers.mapper';
import { mapAllegroEditorParameters } from './allegroOfferParameters';

export async function loadAllegroEditorOptions(baseUrl: string, token: string, offer: AllegroOfferDetails): Promise<AllegroListingEditOptions> {
    const [category, categoryParameters, ...catalogProducts] = await Promise.all([
        AllegroOffersApiClient.getCategory(baseUrl, token, offer.category.id).catch(() => null),
        AllegroOffersApiClient.getCategoryParameters(baseUrl, token, offer.category.id).catch(() => null),
        ...(offer.productSet ?? []).map(({ product }) => product.id
            ? AllegroOffersApiClient.getCatalogProduct(baseUrl, token, product.id).catch(() => null)
            : Promise.resolve(null)),
    ] as const);
    const definitions = categoryParameters?.parameters ?? [];
    const mainProduct = catalogProducts[0];
    const [categoryOptions, productDefinitions] = await Promise.all([
        Promise.all((mainProduct ? mapAllegroCatalogCategories(mainProduct) : [])
            .filter(({ id }) => id !== offer.category.id)
            .map((option) => option.name ? option : AllegroOffersApiClient.getCategory(baseUrl, token, option.id).catch(() => option))),
        Promise.all(catalogProducts.map(async (product, index) => {
            if (!product || index === 0 || product.category.id === offer.category.id) return definitions;
            const result = await AllegroOffersApiClient.getCategoryParameters(baseUrl, token, product.category.id).catch(() => null);
            return result?.parameters ?? null;
        })),
    ]);
    const warnings: string[] = [];
    if (!categoryParameters) warnings.push('Nie udało się pobrać definicji parametrów kategorii. Możesz edytować pozostałe dane.');
    if (catalogProducts.some((product) => !product)) warnings.push('Dla części zestawu nie udało się potwierdzić danych w Katalogu Allegro.');
    if (productDefinitions.includes(null)) warnings.push('Nie udało się pobrać definicji parametrów dla części produktów w zestawie.');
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
                parameters: mapAllegroEditorParameters(definitions.filter(({ options }) => !options.describesProduct), offer.parameters ?? []),
            },
            ...(offer.productSet ?? []).map(({ product }, index, products) => ({
                label: products.length === 1 ? 'Parametry produktu' : `Parametry produktu ${index + 1}`,
                productIndex: index,
                productId: product.id ?? null,
                parameters: mapAllegroEditorParameters(
                    (productDefinitions[index] ?? []).filter(({ options }) => options.describesProduct), product.parameters ?? [], catalogProducts[index] ?? null,
                ),
            })),
        ],
    };
}
