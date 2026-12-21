const { errors, idParameter, object, ref, response, text, uuid } = require('../../../../swagger/docs/crudDocs');
const nullableText = { ...text, nullable: true };
const numericId = { ...text, pattern: '^[1-9]\\d{0,15}$' };
const imageId = { ...text, pattern: '^(?:[1-9]\\d{0,15}|[a-f0-9]{64})$' };
const version = { ...text, pattern: '^[a-f0-9]{64}$' };
const listingDescription = { type: 'array', items: object({ items: { type: 'array', items: { oneOf: [
    object({ type: { ...text, enum: ['TEXT'] }, content: { ...text, description: 'Sanitized listing HTML.' } }),
    object({ type: { ...text, enum: ['IMAGE'] }, url: { ...text, format: 'uri' } }),
] } } }) };
const listingOption = object({ id: text, name: nullableText });
const listingPrice = { type: 'object', nullable: true, required: ['amount', 'currency'], properties: {
    amount: text, currency: nullableText, label: { ...text, description: 'Optional price label, e.g. gross price. Null currency means the provider does not supply a currency code.' },
} };
const listingStock = { ...object({ available: { type: 'integer' }, unit: text }), nullable: true };
const listingImages = {
    images: { type: 'array', items: object({ id: text, url: { ...text, format: 'uri' } }) },
    coverImageId: nullableText,
};
const textArray = { type: 'array', items: text };
const mergeResult = { 'application/json': { schema: object({
    outcomes: { type: 'array', items: object({
        listingId: uuid, status: { ...text, enum: ['deactivated', 'accepted', 'failed'] }, error: nullableText,
    }) },
}) } };
const allegroParameterValue = {
    type: 'object', nullable: true, additionalProperties: false,
    properties: { values: textArray, valuesIds: textArray, rangeValue: object({ from: text, to: text }) },
};
const allegroParameterText = { ...text, minLength: 1, maxLength: 2000 };
const allegroParameterValues = { type: 'array', items: allegroParameterText, maxItems: 100 };
const allegroParameterUpdateValue = {
    ...allegroParameterValue,
    properties: {
        values: allegroParameterValues,
        valuesIds: allegroParameterValues,
        rangeValue: { ...object({ from: allegroParameterText, to: allegroParameterText }), additionalProperties: false },
    },
};
const erliParameterValues = { type: 'array', minItems: 1, maxItems: 200, items: { ...text, minLength: 1, maxLength: 2000 } };
const erliParameterUpdateValue = { nullable: true, oneOf: [
    { ...object({ values: erliParameterValues }), additionalProperties: false },
    { ...object({ valuesIds: erliParameterValues }), additionalProperties: false },
    { ...object({ rangeValue: object({ from: allegroParameterText, to: allegroParameterText }) }), additionalProperties: false },
] };
const structuredDescriptionUpdate = { type: 'array', maxItems: 100, items: {
    ...object({ items: { type: 'array', minItems: 1, maxItems: 2, items: { oneOf: [
        { ...object({ type: { ...text, enum: ['TEXT'] }, content: { ...text, minLength: 1, maxLength: 40000 } }), additionalProperties: false },
        { ...object({ type: { ...text, enum: ['IMAGE'] }, url: { ...text, format: 'uri', maxLength: 2048 } }), additionalProperties: false },
    ] } } }),
    additionalProperties: false,
} };
const allegroParameterCondition = {
    type: 'object', nullable: true,
    properties: {
        parametersWithValue: { type: 'array', items: object({ id: text, oneOfValueIds: textArray }) },
        parametersWithoutValue: { type: 'array', items: object({ id: text }) },
    },
};
const listingSetupAccess = {
    tags: ['MarketplaceIntegrations'], security: [{ cookieAuth: [] }],
    description: 'Requires INTEGRATION:READ and PRODUCT:CREATE. Reads the options for an enabled integration account.',
};
const listingCategory = {
    ...object({ id: text, name: text, leaf: { type: 'boolean' } }),
    properties: { id: text, name: text, leaf: { type: 'boolean' }, parentId: nullableText, path: text },
};
const listingSetupParameterFields = {
    id: text, name: text, type: text, unit: nullableText,
    required: { type: 'boolean' }, editable: { type: 'boolean' },
    dictionary: { type: 'array', items: { type: 'object', properties: {
        id: text, value: text, dependsOnValueIds: { ...textArray, nullable: true },
    }, required: ['id', 'value'] } },
    restrictions: { type: 'object', properties: {
        multipleChoices: { type: 'boolean' }, range: { type: 'boolean' },
        allowedNumberOfValues: { type: 'integer' }, minLength: { type: 'integer' }, maxLength: { type: 'integer' },
        min: { type: 'number' }, max: { type: 'number' }, precision: { type: 'integer' },
    } },
};

module.exports = {
    schemas: {
        MarketplaceListingCategoriesPage: object({
            categories: { type: 'array', items: listingCategory },
            nextCursor: { type: 'integer', nullable: true },
        }),
        MarketplaceListingCategorySearch: object({
            categories: { type: 'array', items: listingCategory },
            indexing: { type: 'boolean', description: 'Always false. Search reads the last completed category catalogue.' },
            error: nullableText,
        }),
        MarketplaceListingSetupParameters: object({
            parameters: { type: 'array', items: {
                ...object(listingSetupParameterFields),
                properties: {
                    ...listingSetupParameterFields,
                    requiredIf: allegroParameterCondition, displayedIf: allegroParameterCondition,
                    dependsOnParameterId: nullableText, customValueId: nullableText,
                    scope: { ...text, enum: ['offer', 'product'] },
                    hasMoreValues: { type: 'boolean', description: 'For a paged eMAG dictionary, another page may contain more values.' },
                },
            } },
            warnings: textArray,
        }),
        MarketplaceListingPublication: object({
            publicationStatus: { ...nullableText, enum: ['UNKNOWN', 'INACTIVE', 'ACTIVATING', 'ACTIVE', 'ENDED', null] },
            operationId: { ...nullableText, minLength: 1, maxLength: 255, description: 'Opaque operation identifier returned by the integration adapter.' },
            retryAfterMs: { type: 'integer', minimum: 0 },
            error: nullableText,
        }),
        MarketplaceListingDetails: { type: 'object', required: [
            'externalId', 'title', 'externalReference', 'publicationStatus', 'category', 'price', 'stock', 'images',
            'summary', 'description', 'parameterGroups', 'informationGroups', 'messages',
        ], properties: {
            externalId: text, title: text, externalReference: nullableText,
            publicationStatus: { ...text, enum: ['UNKNOWN', 'INACTIVE', 'ACTIVATING', 'ACTIVE', 'ENDED'] },
            emagSaleStatus: { ...text, enum: ['PENDING_APPROVAL', 'DOCUMENTATION_REJECTED', 'INVALID_PRICE', 'BLOCKED'],
                description: 'Known eMAG validation issue. Absence does not guarantee availability for sale.' },
            category: { ...object({ id: text, name: nullableText }), nullable: true },
            price: listingPrice,
            stock: listingStock,
            images: { type: 'array', items: { ...text, format: 'uri' } },
            summary: { ...listingDescription, nullable: true, description: 'Separate short description. Null when the channel has no separate summary field; an empty array means the supported field is empty.' },
            description: listingDescription,
            parameterGroups: { type: 'array', items: object({ title: text, parameters: { type: 'array', items: object({
                name: text, values: { type: 'array', items: text },
            }) } }) },
            informationGroups: { type: 'array', items: object({ title: text, fields: { type: 'array', items: object({ label: text, value: text }) } }) },
            messages: { type: 'array', items: object({ type: { ...text, enum: ['error', 'warning'] }, message: text }) },
        } },
        MarketplaceListingPreview: object({
            title: text, externalReference: nullableText,
            publicationStatus: { ...text, enum: ['UNKNOWN', 'INACTIVE', 'ACTIVATING', 'ACTIVE', 'ENDED'] },
            price: listingPrice, stock: listingStock,
            images: { type: 'array', items: text, maxItems: 1 },
        }),
        MarketplaceListingEditOptions: object({
            ...listingImages,
            title: text, reference: text, ean: text, summary: text, description: text, grossPrice: text,
            quantity: { type: 'integer', nullable: true },
            categoryId: nullableText, languageId: nullableText,
            warnings: { type: 'array', items: text },
        }),
        AllegroListingEditOptions: object({
            ...listingImages,
            title: text, reference: text, price: { ...object({ amount: text, currency: text }), nullable: true },
            quantity: { type: 'integer', nullable: true }, description: listingDescription,
            category: listingOption, categoryOptions: { type: 'array', items: listingOption }, warnings: textArray,
            parameterGroups: { type: 'array', items: object({
                label: text, productIndex: { type: 'integer', nullable: true }, productId: nullableText,
                parameters: { type: 'array', items: object({
                    id: text, name: text, type: text, unit: nullableText, value: allegroParameterValue,
                    required: { type: 'boolean' }, editable: { type: 'boolean' }, displayValue: text,
                    displayedIf: allegroParameterCondition, requiredIf: allegroParameterCondition,
                    dependsOnParameterId: nullableText, customValueId: nullableText,
                    dictionary: { type: 'array', items: {
                        ...object({ id: text, value: text, dependsOnValueIds: { ...textArray, nullable: true } }),
                        required: ['id', 'value'],
                    } },
                    restrictions: { type: 'object' },
                }) },
            }) },
        }),
        ErliListingEditOptions: object({
            title: text, reference: text, price: { ...object({ amount: text, currency: text }), nullable: true },
            quantity: { type: 'integer' }, description: { oneOf: [listingDescription, text] },
            images: { type: 'array', items: object({ url: { ...text, format: 'uri' }, previewUrl: { ...text, format: 'uri' } }) },
            galleryVersion: version,
            lockedFields: { type: 'array', items: { ...text, enum: ['title', 'reference', 'grossPrice', 'quantity', 'description', 'gallery', 'parameters'] } },
            archived: { type: 'boolean' },
            parameterWarning: nullableText,
            categoryParameters: {
                ...object({
                    category: object({ id: numericId, name: text }),
                    version,
                    fields: { type: 'array', items: object({
                        id: numericId, name: text, type: { ...text, enum: ['string', 'number', 'range', 'dictionary'] },
                        unit: nullableText, required: { type: 'boolean' }, editable: { type: 'boolean' },
                        clearable: { type: 'boolean' }, value: erliParameterUpdateValue, displayValue: text,
                        dictionary: { type: 'array', items: object({ id: text, value: text }) },
                        restrictions: { type: 'object' },
                    }) },
                }),
                nullable: true,
            },
        }),
        EmagListingEditOptions: object({
            price: { ...object({ amount: text, currency: text }), nullable: true },
            quantity: { type: 'integer', minimum: 0, maximum: 65535, nullable: true },
            documentation: {
                ...object({
                    version,
                    title: text,
                    description: text,
                    images: { ...textArray, nullable: true, description: 'Public image URLs with the main image first.' },
                    canLoadParameters: { type: 'boolean', description: 'Parameters are available via edit-options/features.' },
                    contentInPolish: { type: 'boolean', description: 'Title and description are available in Polish.' },
                }),
                required: ['version', 'title', 'description', 'images', 'canLoadParameters'],
                nullable: true,
            },
            warnings: textArray,
        }),
        EmagListingEditFeatures: object({
            version,
            categoryName: nullableText,
            parameters: { type: 'array', items: object({
                id: numericId, tag: nullableText, name: text, required: { type: 'boolean' }, editable: { type: 'boolean' },
                values: textArray, dictionary: textArray, allowCustomValues: { type: 'boolean' },
                valueLabels: { type: 'object', additionalProperties: text, description: 'Polish display labels keyed by the original eMAG values.' },
                multiple: { type: 'boolean' }, numeric: { type: 'boolean' },
            }) },
            warnings: textArray,
        }),
        MarketplaceListingEditFeatures: object({
            features: { type: 'array', items: object({
                ...listingOption.properties,
                valueIds: { type: 'array', items: text },
                values: { type: 'array', items: listingOption },
            }) },
            unavailableFeatures: { type: 'array', items: text },
            warnings: { type: 'array', items: text },
        }),
        MarketplaceListingImages: object(listingImages),
    },
    paths: {
        '/marketplace-integrations/{id}/emag/offers/{externalId}/end-of-life': {
            post: {
                tags: ['MarketplaceIntegrations'], summary: 'Set eMAG offer status to End of Life',
                description: 'Superadmin only. Uses the seller offer ID on the selected enabled eMAG account. Confirms status 2 without deleting the local product.',
                security: [{ cookieAuth: [] }],
                parameters: [idParameter(), { name: 'externalId', in: 'path', required: true, schema: numericId }],
                responses: {
                    200: { description: 'End of Life confirmed.', content: { 'application/json': { schema: object({ externalId: numericId, alreadyEnded: { type: 'boolean' } }) } } },
                    400: { description: 'Disabled integration.' },
                    401: { description: 'User not authenticated.' },
                    403: { description: 'Superadmin role required.' },
                    404: { description: 'Account or offer not found.' },
                    409: { description: 'Offer busy or status not confirmed.' },
                    422: { description: 'Invalid ID.' },
                },
            },
        },
        '/marketplace-integrations/{id}/listing-options/categories': {
            get: {
                ...listingSetupAccess, summary: 'List categories for new marketplace offers',
                parameters: [
                    idParameter(),
                    { name: 'parentId', in: 'query', schema: text, description: 'Allegro parent category ID.' },
                    { name: 'cursor', in: 'query', schema: { type: 'integer', minimum: 1 }, description: 'ERLI or eMAG cursor returned by the previous page.' },
                ],
                responses: { ...errors, 200: response('Categories for Allegro, ERLI or eMAG.', ref('MarketplaceListingCategoriesPage')) },
            },
        },
        '/marketplace-integrations/{id}/listing-options/categories/search': {
            get: {
                ...listingSetupAccess, summary: 'Search all levels of the marketplace category catalogue',
                parameters: [
                    idParameter(),
                    { name: 'search', in: 'query', schema: { ...text, minLength: 2, maxLength: 120 }, description: 'Case- and diacritic-insensitive substring of the category name or path.' },
                    { name: 'parentId', in: 'query', schema: text, description: 'List the indexed children of this category when there is no search phrase.' },
                    { name: 'root', in: 'query', schema: { type: 'boolean' }, description: 'List root categories when there is no search phrase or parent.' },
                    { name: 'retry', in: 'query', schema: { type: 'boolean' }, description: 'Refresh the category catalogue by synchronizing the integration.' },
                ],
                responses: {
                    ...errors,
                    200: {
                        description: 'Matching categories from the synchronized catalogue.',
                        content: {
                            'application/json': { schema: ref('MarketplaceListingCategorySearch') },
                            'application/x-ndjson': {
                                schema: { type: 'string', description: 'With Accept: application/x-ndjson, category events are followed by a final snapshot event carrying indexing and error.' },
                            },
                        },
                    },
                },
            },
        },
        '/marketplace-integrations/{id}/listing-options/categories/{categoryId}/parameters': {
            get: {
                ...listingSetupAccess, summary: 'List parameters for a category of a new marketplace offer',
                parameters: [
                    idParameter(), { name: 'categoryId', in: 'path', required: true, schema: text },
                    { name: 'includeOptional', in: 'query', schema: { type: 'boolean', enum: [true] }, description: 'For eMAG, include optional parameter definitions and their first page of values.' },
                    { name: 'parameterIds', in: 'query', schema: text, description: 'For eMAG, comma-separated IDs whose dictionaries should be fetched.' },
                    { name: 'valuesPage', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 999999999 }, description: 'For eMAG, return all parameter definitions and one page of dictionary values.' },
                    { name: 'translate', in: 'query', schema: { type: 'string', enum: ['true', 'names', 'values'] }, description: 'For paged eMAG parameters, translate both names and values, only names, or only values into Polish. Dictionary IDs are preserved.' },
                ],
                responses: { ...errors, 200: response('Category parameter definitions.', ref('MarketplaceListingSetupParameters')) },
            },
        },
        '/marketplace-integrations/{id}/listing-options/shipping-rates': {
            get: {
                ...listingSetupAccess, summary: 'List shipping rates for new Allegro and ERLI offers',
                description: listingSetupAccess.description + ' For Allegro, only seller-managed custom rates outside One Fulfillment are returned.',
                parameters: [idParameter()],
                responses: { ...errors, 200: response('Shipping rates from the account.', { type: 'array', items: object({ id: text, name: text }) }) },
            },
        },
        '/marketplace-integrations/{id}/products/{productId}/listings/merge': {
            post: {
                tags: ['MarketplaceIntegrations'], summary: 'Keep one offer active and deactivate the selected offers',
                description: 'Requires INTEGRATION:UPDATE and PRODUCT:UPDATE. All offers must belong to the same product and integration account. The selected offer to keep must be active. Results are reported individually because marketplace updates can partially succeed.',
                security: [{ cookieAuth: [] }],
                parameters: ['id', 'productId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                requestBody: { required: true, content: { 'application/json': { schema: {
                    ...object({ keepListingId: uuid, deactivateListingIds: { type: 'array', minItems: 1, uniqueItems: true, items: uuid } }),
                    additionalProperties: false,
                } } } },
                responses: {
                    200: { description: 'All requests finished synchronously. Inspect each outcome.', content: mergeResult },
                    202: { description: 'At least one request was accepted for asynchronous processing. Inspect each outcome.', content: mergeResult },
                    401: { description: 'User not authenticated.' },
                    403: { description: 'Missing INTEGRATION:UPDATE or PRODUCT:UPDATE.' },
                    409: { description: 'Offers are no longer eligible or a merge is already in progress.' },
                    422: { description: 'Invalid request.' },
                },
            },
        },
        '/marketplace-integrations/{id}/listings/{listingId}/publication': {
            get: {
                tags: ['MarketplaceIntegrations'], summary: 'Check linked offer publication status',
                description: 'Requires INTEGRATION:UPDATE and PRODUCT:UPDATE because it reconciles the local publication status. Supports Allegro, ERLI, eMAG and PrestaShop. For Allegro, operationId is the UUID returned by the publication update. It checks the pending operation and reports any rejection in error alongside the current publication status. Without an Allegro operationId, the adapter reads the current offer. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: [...['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })), { name: 'operationId', in: 'query', required: false, schema: { ...uuid, minLength: 1, maxLength: 255 }, description: 'Only used by Allegro.' }],
                responses: {
                    200: { description: 'Current publication status or a pending operation. Inspect error and operationId.', content: { 'application/json': { schema: { $ref: '#/components/schemas/MarketplaceListingPublication' } } } },
                    400: { description: 'Integration disabled or channel not supported.' },
                    401: { description: 'User not authenticated.' },
                    403: { description: 'Missing INTEGRATION:UPDATE or PRODUCT:UPDATE.' },
                    404: { description: 'Linked offer, integration or remote offer not found.' },
                    422: { description: 'Invalid identifiers or marketplace authorization rejected.' },
                    429: { description: 'Marketplace rate limit exceeded.' },
                    502: { description: 'Marketplace connection failed or returned an invalid response.' },
                },
            },
            patch: {
                tags: ['MarketplaceIntegrations'], summary: 'Change publication status of a linked marketplace offer',
                description: 'Requires INTEGRATION:UPDATE and PRODUCT:UPDATE. ACTIVE activates the offer. ENDED ends it in Allegro and deactivates it in ERLI, eMAG and PrestaShop, which return INACTIVE after confirmation. Allegro may return HTTP 202. Poll the GET endpoint with operationId after retryAfterMs. Allegro requires the OAuth scope allegro:api:sale:offers:write. An audit log records the requested change. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: ['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                requestBody: { required: true, content: { 'application/json': { schema: {
                    ...object({ status: { ...text, enum: ['ACTIVE', 'ENDED'] } }), additionalProperties: false,
                } } } },
                responses: {
                    200: { description: 'Operation finished synchronously; inspect error and publicationStatus.', content: { 'application/json': { schema: { $ref: '#/components/schemas/MarketplaceListingPublication' } } } },
                    202: { description: 'Allegro accepted the change for asynchronous processing.', content: { 'application/json': { schema: { $ref: '#/components/schemas/MarketplaceListingPublication' } } } },
                    400: { description: 'Integration disabled or channel not supported.' },
                    401: { description: 'User not authenticated.' },
                    403: { description: 'Missing INTEGRATION:UPDATE or PRODUCT:UPDATE.' },
                    404: { description: 'Linked offer or integration not found.' },
                    422: { description: 'Invalid request, missing marketplace write permission or offer validation failed.' },
                    429: { description: 'Marketplace rate limit exceeded.' },
                    502: { description: 'Marketplace connection failed or returned an invalid response. Check offer status before retrying.' },
                },
            },
        },
        '/marketplace-integrations/{id}/listings/{listingId}/preview': {
            get: {
                tags: ['MarketplaceIntegrations'], summary: 'Get a linked marketplace offer preview',
                description: 'Requires INTEGRATION:READ and PRODUCT:READ. Returns basic fields available from the offer resource, with at most one image. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: ['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                responses: {
                    200: { description: 'Offer preview.', content: { 'application/json': { schema: { $ref: '#/components/schemas/MarketplaceListingPreview' } } } },
                    401: { description: 'User not authenticated.' },
                    403: { description: 'Missing INTEGRATION:READ or PRODUCT:READ.' },
                    404: { description: 'Linked offer, integration or remote offer not found.' },
                },
            },
        },
        '/marketplace-integrations/{id}/listings/{listingId}': {
            get: {
                tags: ['MarketplaceIntegrations'], summary: 'Read linked marketplace offer details',
                description: 'Requires INTEGRATION:READ and PRODUCT:READ. listingId is the local ProductExternalListing UUID belonging to this integration and an active local product. Reads the saved remote offer ID through the account adapter, without storing offer content or modifying products and listings. Allegro reads its product offer and category using OAuth. ERLI reads GET /products/{externalId} on the base market, converts integer prices from minor currency units, and displays categories, attributes and purchase restrictions. PrestaShop reads GET /products/{id}?output_format=JSON&id_shop={shopId}, uses the first non-empty name translation consistently across localized fields, and enriches it with category, base-product stock and feature dictionaries. The base stock ID comes from shop-scoped product associations. Additional GET permissions are required for categories, stock_availables, product_features and product_feature_values. Enrichment errors become preview warnings. Product image URLs use the public img/p directory; API keys are never sent to the browser. The PrestaShop preview shows the base price including 23% VAT in the shop currency. No currency code is invented. Returns a common read-only preview with sanitized descriptions, images, parameters and additional information. eMAG reads POST /product_offer/read with the saved seller offer id as a top-level filter and verifies that exactly the requested offer is returned. POST /category/read supplies category and characteristic names. Category enrichment failures become warnings. The preview shows seller-owned content, which may differ from the public eMAG catalogue. POST /vat/read supplies market-specific fractional rates matched by vat_id. Gross price is calculated from sale_price with decimal arithmetic and rounded half-up to two decimals, in the returned currency. VAT is not inferred from country or currency; an unknown or unavailable rate leaves the gross price unavailable with an explicit warning. Category and VAT enrichment run concurrently within the existing detail timeout. Missing description or images mean seller content was not returned by the API, not that the public catalogue has no content. estimated_stock is preferred over general_stock, without guessing stock when both are absent. Images are ordered by display_type and deduplicated by URL. Existing eMAG read retries apply; the frontend detail request timeout is 120 seconds to cover both bounded retry sequences. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: [
                    ...['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                    { name: 'translate', in: 'query', schema: { type: 'string', enum: ['true'] }, description: 'Show a machine-translated eMAG offer in Polish.' },
                ],
                responses: {
                    200: { description: 'Current offer preview.', content: { 'application/json': { schema: { $ref: '#/components/schemas/MarketplaceListingDetails' } } } },
                    400: { description: 'Integration is disabled or offer details are not supported by this channel.' },
                    401: { description: 'User not authenticated.' },
                    403: { description: 'Missing INTEGRATION:READ or PRODUCT:READ.' },
                    404: { description: 'Linked offer, active product, integration or remote offer not found.' },
                    422: { description: 'Invalid identifiers or marketplace authorization rejected.' },
                    429: { description: 'Marketplace rate limit exceeded.' },
                    502: { description: 'Marketplace connection failed or returned an invalid response.' },
                },
            },
            patch: {
                tags: ['MarketplaceIntegrations'], summary: 'Edit a linked marketplace offer',
                description: 'Requires INTEGRATION and PRODUCT read and update privileges. PrestaShop supports localized content, seller reference, EAN, gross price at 23% VAT, base product stock, main category, features and cover photo. The API key needs PATCH on products and stock_availables as applicable. When localized values have no IDs, GET access to languages is required. Allegro supports title, reference, price in the existing currency, stock, cover photo and the fields in the allegro object. Parameter changes are merged with a fresh offer read before sending complete parameter arrays to Allegro. Save a category change before editing parameters for the new category. ERLI supports title, reference, gross price in the base market currency, stock, description, a gallery of public image URLs and category parameters. ERLI processes edits asynchronously. The adapter checks the changed values for up to 40 seconds after acceptance and preserves fields frozen in the seller panel. eMAG supports positive gross prices in the existing offer currency and quantities from 0 to 65535 for seller warehouse 1. Eligible eMAG sellers can submit title, HTML description, gallery and characteristic changes for product documentation review. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: ['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                requestBody: { required: true, content: { 'application/json': { schema: {
                    type: 'object', additionalProperties: false, minProperties: 1,
                    properties: {
                        title: { ...text, minLength: 1, maxLength: 128, description: 'Allegro requires 12–75 characters and at least three words.' },
                        reference: { ...text, maxLength: 100, description: 'Up to 64 characters for PrestaShop and 100 for Allegro.' },
                        ean: { ...text, maxLength: 13, pattern: '^\\d{0,13}$' },
                        summary: { ...text, maxLength: 100000 },
                        description: { ...text, maxLength: 1000000 },
                        grossPrice: { ...text, pattern: '^\\d{1,10}(\\.\\d{1,2})?$', description: 'Customer-facing gross price in the shop currency. Allegro requires a positive amount.' },
                        quantity: { type: 'integer', minimum: -2147483648, maximum: 2147483647, description: 'Allegro requires a non-negative quantity.' },
                        coverImageId: imageId,
                        categoryId: numericId,
                        featureValues: { type: 'object', description: 'Keys are numeric PrestaShop feature IDs.', additionalProperties: { type: 'array', maxItems: 1, items: numericId } },
                        allegro: {
                            type: 'object', additionalProperties: false,
                            description: 'Send a category change, description or parameter changes. Parameter changes require parametersCategoryId. For a product parameter, send both productIndex and productId. A null value removes the parameter.',
                            properties: {
                                categoryId: { ...text, pattern: '^[a-zA-Z0-9-]{1,64}$' },
                                description: { ...structuredDescriptionUpdate, description: 'The prepared description must fit within 40,000 bytes.' },
                                parametersCategoryId: { ...text, maxLength: 64 },
                                parameters: { type: 'array', minItems: 1, maxItems: 500, items: {
                                    ...object({ id: numericId, productIndex: { type: 'integer', minimum: 0 }, productId: uuid, value: allegroParameterUpdateValue }),
                                    additionalProperties: false,
                                    required: ['id', 'value'],
                                } },
                            },
                        },
                        erli: {
                            type: 'object', additionalProperties: false, minProperties: 1,
                            properties: {
                                description: { oneOf: [structuredDescriptionUpdate, { ...text, maxLength: 100000, description: 'HTML for offers with a legacy unstructured description.' }] },
                                gallery: {
                                    ...object({
                                        version,
                                        urls: { type: 'array', maxItems: 100, items: { ...text, format: 'uri', maxLength: 2048 } },
                                    }),
                                    additionalProperties: false,
                                    required: ['version', 'urls'],
                                    description: 'Complete ordered gallery. Use the galleryVersion from edit-options.',
                                },
                                parameters: {
                                    ...object({
                                        categoryId: numericId,
                                        version,
                                        changes: { type: 'array', minItems: 1, maxItems: 500, items: {
                                            ...object({ id: numericId, value: erliParameterUpdateValue }),
                                            additionalProperties: false,
                                        } },
                                    }),
                                    additionalProperties: false,
                                    description: 'Send changed attributes for the category and version from edit-options.',
                                },
                            },
                        },
                        emag: {
                            type: 'object', additionalProperties: false, required: ['version'], minProperties: 2,
                            description: 'Use the documentation version from edit-options and send changed fields only. When handling time cannot be read from eMAG, the save uses same-day dispatch (0 days) for warehouse 1.',
                            properties: {
                                version,
                                contentInPolish: { type: 'boolean', description: 'Translate changed Polish title or description to the account market language before saving.' },
                                title: { ...text, minLength: 1, maxLength: 255 },
                                description: { ...text, minLength: 1, maxLength: 1000000, description: 'HTML product description.' },
                                gallery: {
                                    type: 'array', minItems: 1, maxItems: 100, uniqueItems: true,
                                    items: { ...text, format: 'uri', maxLength: 1024 },
                                    description: 'Complete gallery of public HTTP(S) URLs with the main image first.',
                                },
                                parameters: { type: 'array', minItems: 1, maxItems: 500, items: {
                                    ...object({
                                        id: { ...text, pattern: '^[1-9][0-9]{0,4}$' },
                                        tag: { ...text, minLength: 1, maxLength: 255 },
                                        values: { type: 'array', minItems: 1, maxItems: 100, items: { ...text, minLength: 1, maxLength: 255 } },
                                    }),
                                    required: ['id', 'values'],
                                    additionalProperties: false,
                                } },
                            },
                        },
                    },
                } } } },
                responses: {
                    200: { description: 'Updated offer preview.', content: { 'application/json': { schema: { $ref: '#/components/schemas/MarketplaceListingDetails' } } } },
                    400: { description: 'Integration is disabled or editing is not supported by this channel.' },
                    401: { description: 'User not authenticated.' },
                    403: { description: 'Missing required privileges.' },
                    404: { description: 'Linked offer, integration or remote resource not found.' },
                    422: { description: 'Invalid category or feature value, or remote authorization failed.' },
                    409: { description: 'An Allegro edit is already in progress.' },
                    502: { description: 'The marketplace did not confirm the changes or could not return details.' },
                },
            },
        },
        '/marketplace-integrations/{id}/listings/{listingId}/edit-options': {
            get: {
                tags: ['MarketplaceIntegrations'], summary: 'Read editing options for a linked marketplace offer',
                description: 'Requires INTEGRATION and PRODUCT read and update privileges. PrestaShop returns the current product values, photos, main category ID and language ID. Gross price is calculated from the base net price using 23% VAT. Allegro returns structured description, gallery, category options from the product catalog, and category-specific parameters with their current values and editable status. ERLI returns current editable values, frozen fields and the gallery version needed when replacing its images. eMAG returns the gross price based on the offer VAT rate, stock for seller warehouse 1 and versioned product documentation for eligible sellers. A null value means the corresponding eMAG field is unavailable for editing. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: ['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                responses: {
                    200: { description: 'Current offer values.', content: { 'application/json': { schema: { oneOf: [
                        { $ref: '#/components/schemas/MarketplaceListingEditOptions' }, { $ref: '#/components/schemas/AllegroListingEditOptions' },
                        { $ref: '#/components/schemas/ErliListingEditOptions' }, { $ref: '#/components/schemas/EmagListingEditOptions' },
                    ] } } } },
                    400: { description: 'Integration is disabled or editing is not supported by this channel.' },
                    401: { description: 'User not authenticated.' },
                    403: { description: 'Missing required privileges.' },
                    404: { description: 'Linked offer, integration or remote offer not found.' },
                    502: { description: 'The marketplace could not return editing options.' },
                },
            },
        },
        '/marketplace-integrations/{id}/listings/{listingId}/edit-options/categories': {
            get: {
                tags: ['MarketplaceIntegrations'], summary: 'List categories for editing a linked PrestaShop offer',
                description: 'Requires INTEGRATION and PRODUCT read and update privileges. Returns shop categories below the two root levels. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: [
                    ...['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                    { name: 'languageId', in: 'query', required: false, schema: numericId },
                ],
                responses: {
                    200: { description: 'Selectable categories.', content: { 'application/json': { schema: { type: 'array', items: listingOption } } } },
                },
            },
        },
        '/marketplace-integrations/{id}/listings/{listingId}/edit-options/features': {
            get: {
                tags: ['MarketplaceIntegrations'], summary: 'List features for editing a linked marketplace offer',
                description: 'Requires INTEGRATION and PRODUCT read and update privileges. PrestaShop returns assigned and selectable Marka and Model values. eMAG returns the category parameters and available dictionary values for the linked offer. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: ['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                responses: {
                    200: { description: 'Assigned feature values and available choices.', content: { 'application/json': { schema: { oneOf: [
                        { $ref: '#/components/schemas/MarketplaceListingEditFeatures' }, { $ref: '#/components/schemas/EmagListingEditFeatures' },
                    ] } } } },
                },
            },
        },
        '/marketplace-integrations/{id}/listings/{listingId}/images': {
            post: {
                tags: ['MarketplaceIntegrations'], summary: 'Add a photo to a linked marketplace offer',
                description: 'Requires INTEGRATION and PRODUCT read and update privileges. Adds a JPEG or PNG of at most 10 MiB to PrestaShop or Allegro. PrestaShop requires POST access to images. Allegro uploads the file and then updates the offer gallery. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: ['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                requestBody: { required: true, content: { 'multipart/form-data': { schema: object({ image: { type: 'string', format: 'binary' } }) } } },
                responses: {
                    201: { description: 'Current photos and cover photo.', content: { 'application/json': { schema: { $ref: '#/components/schemas/MarketplaceListingImages' } } } },
                    422: { description: 'Invalid image or remote authorization failed.' },
                    502: { description: 'The marketplace did not confirm the image upload.' },
                },
            },
        },
        '/marketplace-integrations/{id}/listings/{listingId}/images/{imageId}': {
            delete: {
                tags: ['MarketplaceIntegrations'], summary: 'Remove a photo from a linked marketplace offer',
                description: 'Requires INTEGRATION and PRODUCT read and update privileges. Only gallery images of the linked offer can be removed. PrestaShop requires DELETE access to images. Allegro requires images used in the description to be removed from the description first. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: [
                    ...['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                    { name: 'imageId', in: 'path', required: true, schema: imageId },
                ],
                responses: {
                    200: { description: 'Photo removed.', content: { 'application/json': { schema: { $ref: '#/components/schemas/MessageResponse' } } } },
                    422: { description: 'Invalid identifier or remote authorization failed.' },
                    502: { description: 'The marketplace did not confirm the image removal.' },
                },
            },
        },
    },
};
