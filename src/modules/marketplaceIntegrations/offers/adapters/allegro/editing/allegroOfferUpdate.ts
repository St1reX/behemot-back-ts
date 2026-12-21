import sanitizeHtml from 'sanitize-html';
import { AppError, ErrorNames } from '../../../../../../errors/errorHandler';
import type { ManagedListingUpdate, MarketplaceListingUpdate } from '../../../types/offers.request.types';
import { mapAllegroCatalogCategories, mapAllegroListingImages } from '../allegroOffers.mapper';
import { mergeAllegroParameters } from './allegroOfferParameters';
import { AllegroOffersApiClient } from '../allegroOffers.apiClient';
import type { AllegroOfferDetails } from '../allegroOffers.schema';

function invalid(message: string): never {
    throw new AppError(ErrorNames.VALIDATION_ERROR, 422, message);
}

export async function prepareAllegroContent(token: string, { title, images, description }: NonNullable<ManagedListingUpdate['content']>) {
    const uploads = new Map<string, string>();
    for (const url of new Set([...(images ?? []), ...(description?.images ?? [])])) {
        uploads.set(url, await AllegroOffersApiClient.uploadImageByUrl(token, url));
    }
    const content = description && sanitizeHtml(description.html, {
        allowedTags: ['h1', 'h2', 'p', 'b', 'ul', 'ol', 'li'],
        allowedAttributes: {}, transformTags: { strong: 'b' },
    }).replace(/(<h[12]>)([\s\S]*?)(<\/h[12]>)/g, (_, open: string, text: string, close: string) =>
        open + text.replace(/<\/?b>/g, '') + close);
    return {
        title,
        images: images?.flatMap((url) => uploads.get(url) ?? []),
        description: description && [
            { items: [{ type: 'TEXT' as const, content: content ?? '' }] },
            ...description.images.flatMap((url) => {
                const uploaded = uploads.get(url);
                return uploaded ? [{ items: [{ type: 'IMAGE' as const, url: uploaded }] }] : [];
            }),
        ],
    };
}

export async function buildAllegroOfferPatch(baseUrl: string, token: string, offer: AllegroOfferDetails, input: MarketplaceListingUpdate) {
    const { title, reference, grossPrice, quantity, coverImageId, allegro } = input;
    if (input.erli || input.emag || input.categoryId || input.featureValues || input.ean !== undefined || input.summary !== undefined || input.description !== undefined) {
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
        if (!mapAllegroCatalogCategories(product).some(({ id }) => id === allegro.categoryId)) {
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
    const offerParameters = offerChanges.length ? mergeAllegroParameters(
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
                parameters: mergeAllegroParameters(product.parameters ?? [], productDefinitions, productChanges, catalogProduct),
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
