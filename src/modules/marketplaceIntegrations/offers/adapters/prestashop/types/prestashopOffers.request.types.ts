export interface PrestashopOfferChanges {
    fields: Partial<Record<'reference' | 'ean13' | 'price', string>>;
    translations: Partial<Record<'name' | 'description_short' | 'description', string>>;
    languageId?: string;
    coverImageId?: string;
    categoryId?: string;
    categories?: string[];
    features?: { id: string; id_feature_value: string }[];
}
