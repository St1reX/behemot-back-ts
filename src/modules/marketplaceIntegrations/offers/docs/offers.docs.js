const { object, text, uuid } = require('../../../../swagger/docs/crudDocs');
const nullableText = { ...text, nullable: true };
const date = { type: 'string', format: 'date-time' };
const syncCounters = object(Object.fromEntries(['created', 'existing', 'missingSku', 'unmatched', 'conflict']
    .map((key) => [key, { type: 'integer', minimum: 0 }])));
const syncProgress = {
    processed: { type: 'integer', minimum: 0 }, total: { type: 'integer', minimum: 0, nullable: true }, counts: syncCounters,
};
const listingDescription = { type: 'array', items: object({ items: { type: 'array', items: { oneOf: [
    object({ type: { ...text, enum: ['TEXT'] }, content: { ...text, description: 'Sanitized listing HTML.' } }),
    object({ type: { ...text, enum: ['IMAGE'] }, url: { ...text, format: 'uri' } }),
] } } }) };
const listingOption = object({ id: text, name: nullableText });
const listingImages = {
    images: { type: 'array', items: object({ id: text, url: { ...text, format: 'uri' } }) },
    coverImageId: nullableText,
};
const textArray = { type: 'array', items: text };
const allegroParameterValue = {
    type: 'object', nullable: true, additionalProperties: false,
    properties: { values: textArray, valuesIds: textArray, rangeValue: object({ from: text, to: text }) },
};
const allegroParameterCondition = {
    type: 'object', nullable: true,
    properties: {
        parametersWithValue: { type: 'array', items: object({ id: text, oneOfValueIds: textArray }) },
        parametersWithoutValue: { type: 'array', items: object({ id: text }) },
    },
};

module.exports = {
    schemas: {
        MarketplaceListingPublication: object({
            publicationStatus: { ...nullableText, enum: ['UNKNOWN', 'INACTIVE', 'ACTIVATING', 'ACTIVE', 'ENDED', null] },
            operationId: { ...nullableText, minLength: 1, maxLength: 255, description: 'Opaque operation identifier returned by the integration adapter.' },
            retryAfterMs: { type: 'integer', minimum: 0 },
            error: nullableText,
        }),
        MarketplaceListingDetails: object({
            externalId: text, title: text, externalReference: nullableText,
            publicationStatus: { ...text, enum: ['UNKNOWN', 'INACTIVE', 'ACTIVATING', 'ACTIVE', 'ENDED'] },
            category: { ...object({ id: text, name: nullableText }), nullable: true },
            price: { type: 'object', nullable: true, required: ['amount', 'currency'], properties: {
                amount: text, currency: nullableText, label: { ...text, description: 'Optional price label, e.g. gross price. Null currency means the provider does not supply a currency code.' },
            } },
            stock: { ...object({ available: { type: 'integer' }, unit: text }), nullable: true },
            images: { type: 'array', items: { ...text, format: 'uri' } },
            summary: { ...listingDescription, nullable: true, description: 'Separate short description. Null when the channel has no separate summary field; an empty array means the supported field is empty.' },
            description: listingDescription,
            parameterGroups: { type: 'array', items: object({ title: text, parameters: { type: 'array', items: object({
                name: text, values: { type: 'array', items: text },
            }) } }) },
            informationGroups: { type: 'array', items: object({ title: text, fields: { type: 'array', items: object({ label: text, value: text }) } }) },
            messages: { type: 'array', items: object({ type: { ...text, enum: ['error', 'warning'] }, message: text }) },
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
        MarketplaceListingsSyncEvent: {
            oneOf: [
                { type: 'object', required: ['type', 'stage', 'processed', 'total', 'counts'], properties: {
                    type: { type: 'string', enum: ['progress'] }, stage: { type: 'string', enum: ['loading', 'linking', 'waiting'] },
                    message: text, ...syncProgress,
                } },
                { type: 'object', required: ['type', 'completed', 'startedAt', 'finishedAt', 'processed', 'total', 'counts', 'issues'], properties: {
                    type: { type: 'string', enum: ['complete'] }, completed: { type: 'boolean' }, startedAt: date, finishedAt: date,
                    error: text, ...syncProgress,
                    issues: { type: 'array', maxItems: 20, items: object({ externalId: text, sku: nullableText, message: text }) },
                } },
                object({ type: { type: 'string', enum: ['heartbeat'] } }),
                object({ type: { type: 'string', enum: ['error'] }, message: text }),
            ],
        },
    },
    paths: {
        '/marketplace-integrations/{id}/listings/{listingId}/publication': {
            get: {
                tags: ['MarketplaceIntegrations'], summary: 'Check linked offer publication status',
                description: 'Requires INTEGRATION:UPDATE and PRODUCT:UPDATE because this read reconciles publicationStatus in the local listing. Currently supports Allegro only. If operationId is provided in the query, checks GET /sale/product-offers/{offerId}/operations/{operationId}; HTTP 202 remains pending and HTTP 303 triggers a fresh offer read. An operation rejection is returned in error with the current publicationStatus, not reported as success. Without operationId, reads the current offer directly. The backend stores no publication operation state and uses no Redis locks. Updates only publicationStatus; content synchronization fields are unchanged. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: [...['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })), { name: 'operationId', in: 'query', required: false, schema: { ...text, minLength: 1, maxLength: 255 } }],
                responses: {
                    200: { description: 'Current publication status or a pending operation. Inspect error and operationId.', content: { 'application/json': { schema: { $ref: '#/components/schemas/MarketplaceListingPublication' } } } },
                    400: { description: 'Integration disabled or channel not supported.' },
                    401: { description: 'User not authenticated.' },
                    403: { description: 'Missing INTEGRATION:UPDATE or PRODUCT:UPDATE.' },
                    404: { description: 'Linked offer, integration or Allegro operation not found.' },
                    422: { description: 'Invalid identifiers or Allegro authorization rejected.' },
                    429: { description: 'Allegro rate limit exceeded.' },
                    502: { description: 'Allegro connection failed or returned an invalid response.' },
                },
            },
            patch: {
                tags: ['MarketplaceIntegrations'], summary: 'Activate or end a linked Allegro offer',
                description: 'Requires INTEGRATION:UPDATE and PRODUCT:UPDATE. Resolves the external offer ID and credentials from the saved integration. Sends only publication.status to PATCH /sale/product-offers/{offerId}: ACTIVE activates/resumes an offer, ENDED ends it. No worker is used. HTTP 202 means Allegro accepted the request, not that publication succeeded; poll the GET endpoint using retryAfterMs. The response returns operationId to the frontend for subsequent status requests. An audit log records the requested change. Existing OAuth connections need reauthorization with allegro:api:sale:offers:write. An ambiguous connection failure must be followed by a status check before resending. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: ['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                requestBody: { required: true, content: { 'application/json': { schema: object({ status: { ...text, enum: ['ACTIVE', 'ENDED'] } }) } } },
                responses: {
                    200: { description: 'Operation finished synchronously; inspect error and publicationStatus.', content: { 'application/json': { schema: { $ref: '#/components/schemas/MarketplaceListingPublication' } } } },
                    202: { description: 'Allegro accepted the change for asynchronous processing.', content: { 'application/json': { schema: { $ref: '#/components/schemas/MarketplaceListingPublication' } } } },
                    400: { description: 'Integration disabled or channel not supported.' },
                    401: { description: 'User not authenticated.' },
                    403: { description: 'Missing INTEGRATION:UPDATE or PRODUCT:UPDATE.' },
                    404: { description: 'Linked offer or integration not found.' },
                    422: { description: 'Invalid request, missing Allegro write permission or offer validation failed.' },
                    429: { description: 'Allegro rate limit exceeded.' },
                    502: { description: 'Allegro connection failed or returned an invalid response; check offer status before retrying.' },
                },
            },
        },
        '/marketplace-integrations/{id}/listings/{listingId}': {
            get: {
                tags: ['MarketplaceIntegrations'], summary: 'Read linked marketplace offer details',
                description: 'Requires INTEGRATION:READ and PRODUCT:READ. listingId is the local ProductExternalListing UUID belonging to this integration and an active local product. Reads the saved remote offer ID through the account adapter, without storing offer content or modifying products and listings. Allegro reads its product offer and category using OAuth. ERLI reads GET /products/{externalId} on the base market, converts integer prices from minor currency units, and displays categories, attributes and purchase restrictions. PrestaShop reads GET /products/{id}?output_format=JSON&id_shop={shopId}, uses the first non-empty name translation consistently across localized fields, and enriches it with category, base-product stock and feature dictionaries. The base stock ID comes from shop-scoped product associations. Additional GET permissions are required for categories, stock_availables, product_features and product_feature_values. Enrichment errors become preview warnings. Product image URLs use the public img/p directory; API keys are never sent to the browser. The PrestaShop preview shows the base price including 23% VAT in the shop currency. No currency code is invented. Returns a common read-only preview with sanitized descriptions, images, parameters and additional information. eMAG reads POST /product_offer/read with the saved seller offer id as a top-level filter and verifies that exactly the requested offer is returned. POST /category/read supplies category and characteristic names. Category enrichment failures become warnings. The preview shows seller-owned content, which may differ from the public eMAG catalogue. POST /vat/read supplies market-specific fractional rates matched by vat_id. Gross price is calculated from sale_price with decimal arithmetic and rounded half-up to two decimals, in the returned currency. VAT is not inferred from country or currency; an unknown or unavailable rate leaves the gross price unavailable with an explicit warning. Category and VAT enrichment run concurrently within the existing detail timeout. Missing description or images mean seller content was not returned by the API, not that the public catalogue has no content. estimated_stock is preferred over general_stock, without guessing stock when both are absent. Images are ordered by display_type and deduplicated by URL. Existing eMAG read retries apply; the frontend detail request timeout is 120 seconds to cover both bounded retry sequences. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: ['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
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
                description: 'Requires INTEGRATION and PRODUCT read and update privileges. PrestaShop supports localized content, seller reference, EAN, gross price at 23% VAT, base product stock, main category, features and cover photo. The API key needs PATCH on products and stock_availables as applicable. When localized values have no IDs, GET access to languages is required. Allegro supports title, reference, price in the existing currency, stock, cover photo and the fields in the allegro object. Parameter changes are merged with a fresh offer read before sending complete parameter arrays to Allegro. Save a category change before editing parameters for the new category. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: ['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                requestBody: { required: true, content: { 'application/json': { schema: {
                    type: 'object', additionalProperties: false, minProperties: 1,
                    properties: {
                        title: { ...text, minLength: 1, maxLength: 128 },
                        reference: { ...text, maxLength: 100, description: 'Up to 64 characters for PrestaShop and 100 for Allegro.' },
                        ean: { ...text, maxLength: 13 },
                        summary: text,
                        description: text,
                        grossPrice: { ...text, description: 'Customer-facing gross price in the shop currency, with up to two decimal places.' },
                        quantity: { type: 'integer', minimum: -2147483648, maximum: 2147483647 },
                        coverImageId: text,
                        categoryId: text,
                        featureValues: { type: 'object', additionalProperties: { type: 'array', maxItems: 1, items: text } },
                        allegro: { type: 'object', additionalProperties: false, properties: {
                            categoryId: text, description: listingDescription, parametersCategoryId: text,
                            parameters: { type: 'array', items: {
                                ...object({ id: text, productIndex: { type: 'integer', minimum: 0 }, productId: uuid, value: allegroParameterValue }),
                                required: ['id', 'value'],
                            } },
                        } },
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
                description: 'Requires INTEGRATION and PRODUCT read and update privileges. PrestaShop returns the current product values, photos, main category ID and language ID. Gross price is calculated from the base net price using 23% VAT. Allegro returns structured description, gallery, category options from the product catalog, and category-specific parameters with their current values and editable status. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: ['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                responses: {
                    200: { description: 'Current offer values.', content: { 'application/json': { schema: { oneOf: [
                        { $ref: '#/components/schemas/MarketplaceListingEditOptions' }, { $ref: '#/components/schemas/AllegroListingEditOptions' },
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
                    { name: 'languageId', in: 'query', required: false, schema: text },
                ],
                responses: {
                    200: { description: 'Selectable categories.', content: { 'application/json': { schema: { type: 'array', items: listingOption } } } },
                },
            },
        },
        '/marketplace-integrations/{id}/listings/{listingId}/edit-options/features': {
            get: {
                tags: ['MarketplaceIntegrations'], summary: 'List features for editing a linked PrestaShop offer',
                description: 'Requires INTEGRATION and PRODUCT read and update privileges. Returns assigned and selectable Marka and Model values. Cache-Control: no-store.',
                security: [{ cookieAuth: [] }],
                parameters: ['id', 'listingId'].map((name) => ({ name, in: 'path', required: true, schema: uuid })),
                responses: {
                    200: { description: 'Assigned feature values and available choices.', content: { 'application/json': { schema: { $ref: '#/components/schemas/MarketplaceListingEditFeatures' } } } },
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
                    { name: 'imageId', in: 'path', required: true, schema: text },
                ],
                responses: {
                    200: { description: 'Photo removed.', content: { 'application/json': { schema: { $ref: '#/components/schemas/MessageResponse' } } } },
                    422: { description: 'Invalid identifier or remote authorization failed.' },
                    502: { description: 'The marketplace did not confirm the image removal.' },
                },
            },
        },
        '/marketplace-integrations/{id}/listings/synchronize': {
            post: {
                tags: ['MarketplaceIntegrations'], summary: 'Synchronize marketplace offer links with local products',
                description: 'Requires INTEGRATION:UPDATE and PRODUCT:UPDATE. Resolves the channel and credentials from the saved integration and uses its adapter.offers.getListings method. Allegro, ERLI, eMAG and PrestaShop implement offer retrieval; unsupported channels return 400 before the stream starts. Adapter results provide offer IDs, SKU references and pagination; page size is selected by the adapter. ERLI uses POST /products/_search with pages of 200, ascending marketplaceId as a numeric pagination cursor, externalId as the API offer identifier and sku as the product reference. PrestaShop reads products only (not combinations) in pages of 200, matches reference to local SKU and uses the saved externalAccountId as id_shop. Its API key requires GET access to products. Product active and state flags determine publication status. eMAG uses POST /product_offer/read with top-level currentPage and itemsPerPage (100 per page), without a status filter. It maps id to the offer identifier, part_number to the SKU reference, and status 0/1/2 to INACTIVE/ACTIVE/ENDED. part_number_key builds a public catalogue product link for the saved market; the seller website url is not used. eMAG progress also has an unknown total without an extra count request. Its read request retries transient failures up to three times after 1, 2 and 3 seconds (four attempts in total): network/timeouts, invalid response JSON or schema, HTTP 408/5xx and isError=true. Permanent 4xx and HTTP 429 are not retried by the eMAG read helper; rate limiting remains handled by the synchronization service. Progress total is null when the adapter does not provide a total count; successful completion sets it to processed. Creates missing ProductExternalListing links on the integration channel without changing remote offers, product content, legacy flags or content sync status. Refreshes externalUrl, publicationStatus and lastImportedAt on existing valid links without reassigning products or altering existing operation statuses and sent-content versions. New links explicitly use SYNCED for the successful import, with lastSyncedContentVersion and lastSyncedAt left null; no content upload is claimed. Conflicting or deleted links and unknown SKU are reported without reassignment. The existing counter includes refreshed links. Concurrent synchronization runs are not currently prevented. Retries a rate-limited page at most three times after 60, 120 and 180 seconds. Disconnect stops further batches; committed links remain. The stream emits progress, complete, heartbeat and error events. HTTP 200 alone does not confirm success: inspect complete.completed and complete.error. Completion includes counters and the first 20 skipped-offer examples. Allegro profile-only OAuth connections require reauthorization.',
                security: [{ cookieAuth: [] }],
                parameters: [{ name: 'id', in: 'path', required: true, schema: uuid }],
                responses: {
                    200: { description: 'NDJSON events, one JSON object per line.', content: { 'application/x-ndjson': { schema: { $ref: '#/components/schemas/MarketplaceListingsSyncEvent' } } } },
                    400: { description: 'Integration is disabled or its adapter does not support listing synchronization yet.' },
                    401: { description: 'User not authenticated.' },
                    403: { description: 'Missing INTEGRATION:UPDATE or PRODUCT:UPDATE.' },
                    404: { description: 'Integration not found.' },
                    409: { description: 'Integration was deleted, disabled or changed during synchronization.' },
                    422: { description: 'Invalid integration identifier.' },
                },
            },
        },
    },
};
