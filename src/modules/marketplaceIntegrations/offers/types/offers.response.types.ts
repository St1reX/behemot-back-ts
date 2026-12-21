import type { ListingPublicationStatus } from '@prisma/client';
import type { AllegroParameterValue, ErliParameterUpdate } from './offers.request.types';

export interface EmagEndOfLifeResult {
    externalId: string;
    alreadyEnded: boolean;
}

export interface MarketplaceListingOption {
    id: string;
    name: string | null;
}

export interface MarketplaceListingImages {
    images: { id: string; url: string }[];
    coverImageId: string | null;
}

export interface PrestashopListingEditOptions extends MarketplaceListingImages {
    title: string;
    reference: string;
    ean: string;
    summary: string;
    description: string;
    grossPrice: string;
    quantity: number | null;
    categoryId: string | null;
    languageId: string | null;
    warnings: string[];
}

export interface PrestashopListingEditFeatures {
    features: (MarketplaceListingOption & {
        valueIds: string[];
        values: MarketplaceListingOption[];
    })[];
    unavailableFeatures: string[];
    warnings: string[];
}

export interface MarketplaceListingPublication {
    publicationStatus: ListingPublicationStatus | null;
    operationId: string | null;
    retryAfterMs: number;
    error: string | null;
}

export interface MarketplaceListingMergeOutcome {
    listingId: string;
    status: 'deactivated' | 'accepted' | 'failed';
    error: string | null;
}

export interface MarketplaceListingDetails {
    externalId: string;
    title: string;
    externalReference: string | null;
    publicationStatus: ListingPublicationStatus;
    emagSaleStatus?: 'PENDING_APPROVAL' | 'DOCUMENTATION_REJECTED' | 'INVALID_PRICE' | 'BLOCKED';
    category: { id: string; name: string | null } | null;
    price: { amount: string; currency: string | null; label?: string } | null;
    stock: { available: number; unit: string } | null;
    images: string[];
    summary: MarketplaceListingDetails['description'] | null;
    description: { items: ({ type: 'TEXT'; content: string } | { type: 'IMAGE'; url: string })[] }[];
    parameterGroups: { title: string; parameters: { name: string; values: string[] }[] }[];
    informationGroups: { title: string; fields: { label: string; value: string }[] }[];
    messages: { type: 'error' | 'warning'; message: string }[];
}

export type MarketplaceListingPreview = Pick<MarketplaceListingDetails,
    'title' | 'externalReference' | 'publicationStatus' | 'price' | 'stock' | 'images'>;

export interface ErliListingEditOptions {
    title: string;
    reference: string;
    price: MarketplaceListingDetails['price'];
    quantity: number;
    description: MarketplaceListingDetails['description'] | string;
    images: { url: string; previewUrl: string }[];
    galleryVersion: string;
    lockedFields: ('title' | 'reference' | 'grossPrice' | 'quantity' | 'description' | 'gallery' | 'parameters')[];
    archived: boolean;
    categoryParameters: {
        category: { id: string; name: string };
        version: string;
        fields: ErliListingParameter[];
    } | null;
    parameterWarning: string | null;
}

export interface EmagListingEditOptions {
    price: { amount: string; currency: string } | null;
    quantity: number | null;
    documentation: {
        version: string;
        title: string;
        description: string;
        images: string[] | null;
        canLoadParameters: boolean;
        contentInPolish?: boolean;
    } | null;
    warnings: string[];
}

export interface EmagListingEditFeatures {
    version: string;
    parameters: EmagListingParameter[];
    categoryName: string | null;
    warnings: string[];
}

export interface EmagListingParameter {
    id: string;
    tag: string | null;
    name: string;
    required: boolean;
    editable: boolean;
    values: string[];
    dictionary: string[];
    valueLabels?: Record<string, string>;
    allowCustomValues: boolean;
    multiple: boolean;
    numeric: boolean;
}

export interface ErliListingParameter {
    id: string;
    name: string;
    type: 'number' | 'range' | 'dictionary' | 'string';
    unit: string | null;
    required: boolean;
    editable: boolean;
    clearable: boolean;
    value: ErliParameterUpdate['changes'][number]['value'];
    displayValue: string;
    dictionary: { id: string; value: string }[];
    restrictions: {
        multipleChoices: boolean;
        allowedNumberOfValues: number;
        maxLength: number;
        range: boolean;
        min?: number;
        max?: number;
        precision?: number;
    };
}

interface AllegroParameterCondition {
    parametersWithValue?: { id: string; oneOfValueIds: string[] }[] | null;
    parametersWithoutValue?: { id: string }[] | null;
}

export interface AllegroListingParameter {
    id: string;
    name: string;
    type: string;
    required: boolean;
    requiredIf: AllegroParameterCondition | null;
    displayedIf: AllegroParameterCondition | null;
    dependsOnParameterId: string | null;
    unit: string | null;
    value: AllegroParameterValue | null;
    displayValue: string;
    editable: boolean;
    dictionary: { id: string; value: string; dependsOnValueIds?: string[] | null }[];
    customValueId: string | null;
    restrictions: {
        multipleChoices?: boolean;
        allowedNumberOfValues?: number;
        minLength?: number;
        maxLength?: number;
        range?: boolean;
        min?: number;
        max?: number;
        precision?: number;
    };
}

export interface AllegroListingEditOptions extends MarketplaceListingImages {
    title: string;
    reference: string;
    price: { amount: string; currency: string } | null;
    quantity: number | null;
    category: MarketplaceListingOption;
    categoryOptions: MarketplaceListingOption[];
    description: MarketplaceListingDetails['description'];
    warnings: string[];
    parameterGroups: {
        label: string;
        productIndex: number | null;
        productId: string | null;
        parameters: AllegroListingParameter[];
    }[];
}

export interface MarketplaceListingCategory {
    id: string;
    name: string;
    leaf: boolean;
    parentId?: string | null;
    path?: string;
}

export interface MarketplaceListingCategorySearch {
    categories: MarketplaceListingCategory[];
    indexing: boolean;
    error: string | null;
}

export type MarketplaceListingCategorySearchEvent =
    | { type: 'category'; category: MarketplaceListingCategory }
    | { type: 'snapshot'; indexing: boolean; error: string | null }
    | { type: 'heartbeat' };

export interface MarketplaceListingCategoriesPage {
    categories: MarketplaceListingCategory[];
    nextCursor: number | null;
}

export interface MarketplaceListingSetupParameter extends Pick<AllegroListingParameter,
    'id' | 'name' | 'type' | 'unit' | 'required' | 'dictionary' | 'restrictions' | 'editable'> {
    requiredIf?: AllegroListingParameter['requiredIf'];
    displayedIf?: AllegroListingParameter['displayedIf'];
    dependsOnParameterId?: string | null;
    customValueId?: string | null;
    scope?: 'product' | 'offer';
    hasMoreValues?: boolean;
}

export interface MarketplaceListingSetupParameters {
    parameters: MarketplaceListingSetupParameter[];
    warnings: string[];
}
