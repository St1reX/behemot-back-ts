import { openAsBlob } from 'node:fs';
import type { z, ZodType, ZodTypeDef } from 'zod';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { escapeListingText } from '../../../../productListingTemplate/utils/rendering/listingHtml';
import type { UploadedFile } from '../../../../../types/upload.types';
import type { PrestashopConnectionSchema } from '../../../providers/prestashop/prestashopConnection.schema';
import { requestPrestashop } from '../../../providers/prestashop/prestashop.request';
import type { MarketplaceListingsPageOptions } from '../../types/offers.types';
import {
    PrestashopEditableFeatureValuesSchema, PrestashopLanguagesSchema, PrestashopOfferCategoriesSchema, PrestashopOfferCategorySchema, PrestashopOfferDetailsSchema,
    PrestashopOfferForEditSchema, PrestashopOfferPublicationSchema, PrestashopOffersSchema, PrestashopOfferStockSchema,
    PrestashopProductFeaturesSchema, PrestashopProductFeatureValuesSchema,
} from './prestashopOffers.schema';

export type PrestashopOfferConnection = z.infer<typeof PrestashopConnectionSchema> & { shopId: string };

export interface PrestashopOfferChanges {
    fields: Partial<Record<'reference' | 'ean13' | 'price', string>>;
    translations: Partial<Record<'name' | 'description_short' | 'description', string>>;
    languageId?: string;
    coverImageId?: string;
    categoryId?: string;
    categories?: string[];
    features?: { id: string; id_feature_value: string }[];
}

export class PrestashopOffersApiClient {
    static deleteProduct(baseUrl: string, apiKey: string, shopId: string, externalId: string) {
        return requestPrestashop(baseUrl, apiKey, this.productResource(externalId), null, { shopId, method: 'DELETE' });
    }

    static updateOfferActive(baseUrl: string, apiKey: string, shopId: string, externalId: string, active: boolean) {
        const path = this.productResource(externalId);
        return requestPrestashop(baseUrl, apiKey, path, null, {
            shopId,
            xml: `<prestashop><product><id>${externalId}</id><active>${active ? '1' : '0'}</active></product></prestashop>`,
        });
    }

    static getOfferPublication(baseUrl: string, apiKey: string, shopId: string, externalId: string) {
        return this.readProduct(baseUrl, apiKey, shopId, externalId, PrestashopOfferPublicationSchema);
    }

    static getOffer(baseUrl: string, apiKey: string, shopId: string, externalId: string) {
        return this.readProduct(baseUrl, apiKey, shopId, externalId, PrestashopOfferDetailsSchema);
    }

    static getOfferForEdit(baseUrl: string, apiKey: string, shopId: string, externalId: string) {
        return this.readProduct(baseUrl, apiKey, shopId, externalId, PrestashopOfferForEditSchema);
    }

    static getCategory(baseUrl: string, apiKey: string, shopId: string, categoryId: string) {
        return requestPrestashop(baseUrl, apiKey, `categories/${encodeURIComponent(categoryId)}`, PrestashopOfferCategorySchema, { shopId });
    }

    static getCategories(baseUrl: string, apiKey: string, shopId: string) {
        return requestPrestashop(baseUrl, apiKey, 'categories', PrestashopOfferCategoriesSchema, {
            shopId, query: { display: '[id,id_parent,level_depth,name]', sort: '[id_ASC]' },
        });
    }

    static getStock(baseUrl: string, apiKey: string, shopId: string, stockId: string) {
        return requestPrestashop(baseUrl, apiKey, `stock_availables/${encodeURIComponent(stockId)}`, PrestashopOfferStockSchema, { shopId });
    }

    static getActiveLanguages(baseUrl: string, apiKey: string, shopId: string) {
        return requestPrestashop(baseUrl, apiKey, 'languages', PrestashopLanguagesSchema, {
            shopId, query: { display: '[id]', 'filter[active]': '1' },
        });
    }

    static updateStock(baseUrl: string, apiKey: string, shopId: string, stockId: string, quantity: number) {
        return requestPrestashop(baseUrl, apiKey, `stock_availables/${encodeURIComponent(stockId)}`, null, {
            shopId,
            xml: `<prestashop><stock_available><id>${stockId}</id><quantity>${quantity}</quantity></stock_available></prestashop>`,
        });
    }

    static async uploadImage(baseUrl: string, apiKey: string, shopId: string, externalId: string, file: UploadedFile) {
        const form = new FormData();
        form.append('image', await openAsBlob(file.filePath, { type: file.mimeType }), file.mimeType === 'image/png' ? 'image.png' : 'image.jpg');
        return requestPrestashop(baseUrl, apiKey, `images/${this.productResource(externalId)}`, null, { shopId, method: 'POST', form });
    }

    static deleteImage(baseUrl: string, apiKey: string, shopId: string, externalId: string, imageId: string) {
        return requestPrestashop(baseUrl, apiKey, `images/${this.productResource(externalId)}/${encodeURIComponent(imageId)}`, null, { shopId, method: 'DELETE' });
    }

    static getFeatures(baseUrl: string, apiKey: string, shopId: string, ids?: string[]) {
        return requestPrestashop(baseUrl, apiKey, 'product_features', PrestashopProductFeaturesSchema, {
            shopId,
            query: { display: 'full', ...(ids ? { 'filter[id]': `[${[...new Set(ids)].join('|')}]` } : {}) },
        });
    }

    static getFeatureValues(baseUrl: string, apiKey: string, shopId: string, ids: string[]) {
        return requestPrestashop(baseUrl, apiKey, 'product_feature_values', PrestashopProductFeatureValuesSchema, {
            shopId,
            query: { display: 'full', 'filter[id]': `[${[...new Set(ids)].join('|')}]` },
        });
    }

    static getEditableFeatureValues(baseUrl: string, apiKey: string, shopId: string, featureId: string, valueIds?: string[]) {
        return requestPrestashop(baseUrl, apiKey, 'product_feature_values', PrestashopEditableFeatureValuesSchema, {
            shopId,
            query: {
                display: 'full',
                'filter[id_feature]': `[${featureId}]`,
                ...(valueIds ? { 'filter[id]': `[${valueIds.join('|')}]` } : {}),
            },
        });
    }

    static updateOffer(baseUrl: string, apiKey: string, shopId: string, externalId: string, changes: PrestashopOfferChanges) {
        const fields = Object.entries(changes.fields).map(([field, value]) => `<${field}>${escapeListingText(value)}</${field}>`).join('');
        const translations = Object.entries(changes.translations).map(([field, value]) =>
            `<${field}><language id="${changes.languageId}">${escapeListingText(value)}</language></${field}>`,
        ).join('');
        const cover = changes.coverImageId ? `<id_default_image>${changes.coverImageId}</id_default_image>` : '';
        const category = changes.categoryId ? `<id_category_default>${changes.categoryId}</id_category_default>` : '';
        const categories = changes.categories === undefined ? '' : `<categories>${changes.categories
            .map((id) => `<category><id>${id}</id></category>`).join('')}</categories>`;
        const features = changes.features === undefined ? '' : `<product_features>${changes.features
            .map(({ id, id_feature_value }) => `<product_feature><id>${id}</id><id_feature_value>${id_feature_value}</id_feature_value></product_feature>`)
            .join('')}</product_features>`;
        const associations = categories || features ? `<associations>${categories}${features}</associations>` : '';
        return requestPrestashop(baseUrl, apiKey, this.productResource(externalId), null, {
            shopId,
            xml: `<prestashop><product><id>${externalId}</id>${fields}${translations}${cover}${category}${associations}</product></prestashop>`,
        });
    }

    static getOffers(baseUrl: string, apiKey: string, shopId: string, { limit, offset }: Required<MarketplaceListingsPageOptions>) {
        return requestPrestashop(baseUrl, apiKey, 'products', PrestashopOffersSchema, {
            shopId,
            query: { display: '[id,reference,active,state]', sort: '[id_ASC]', limit: `${offset},${limit}` },
        });
    }

    private static productResource(externalId: string) {
        if (!/^[1-9]\d*$/.test(externalId)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nieprawidłowy identyfikator produktu PrestaShop.');
        }
        return `products/${externalId}`;
    }

    private static async readProduct<T extends { product: { id: string } }>(
        baseUrl: string, apiKey: string, shopId: string, externalId: string,
        schema: ZodType<T, ZodTypeDef, unknown>,
    ): Promise<T['product']> {
        const { product } = await requestPrestashop(baseUrl, apiKey, this.productResource(externalId), schema, { shopId });
        if (product.id !== externalId) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'PrestaShop zwrócił inny produkt niż żądany.');
        }
        return product;
    }

}
