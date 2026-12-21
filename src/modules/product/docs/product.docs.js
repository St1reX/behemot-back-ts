const {
  createCrudDocs, object, text, uuid, namedRelation, departmentRelation, carModelRelation, carGenerationRelation,
  errors, idParameter, json, ref, response,
} = require('../../../swagger/docs/crudDocs');

const decimal = { type: 'number', minimum: 0, maximum: 9999.99, multipleOf: 0.01 };
const dimension = { ...decimal, exclusiveMinimum: true };
const weight = { type: 'number', minimum: 0, exclusiveMinimum: true, maximum: 9999.999, multipleOf: 0.001 };
// Prisma.Decimal.toJSON() returns a string; request bodies require JSON numbers.
const decimalResponse = { type: 'string', example: '34.99', description: 'Decimal serialized as a JSON string.' };
const fitment = object({
  id: uuid, isPrimary: { type: 'boolean' },
  carBrand: { ...namedRelation, nullable: true },
  carModel: { ...carModelRelation, nullable: true },
  carGeneration: { ...carGenerationRelation, nullable: true },
});
const fitmentInput = object({
  id: uuid, carBrandId: { ...uuid, nullable: true }, carModelId: { ...uuid, nullable: true },
  carGenerationId: { ...uuid, nullable: true }, isPrimary: { type: 'boolean' },
});
fitmentInput.required = ['isPrimary'];
const body = object({
  isManagedByBehemot: { type: 'boolean', description: 'Management mode, independent of imported origin. Defaults to true on creation through the product API. Omission on update preserves the current value.' },
  imagesUrls: { type: 'array', items: { ...text, format: 'uri' } },
  descriptionImagesUrls: { type: 'array', items: { ...text, format: 'uri' } },
  price: decimal,
  customName: { ...text, minLength: 1, maxLength: 255, nullable: true },
  customSummary: { ...text, nullable: true },
  customDescription: { ...text, nullable: true },
  internalNote: { ...text, nullable: true },
  side: { ...text, enum: ['LEFT', 'RIGHT', 'BOTH', 'NONE'] },
  weight, length: dimension, width: dimension, height: { ...dimension, nullable: true },
  sku: { ...text, minLength: 1 }, ean: { ...text, minLength: 1 },
  oem: { type: 'array', items: { ...text, minLength: 1 } },
  warehouseLocation: { ...text, minLength: 1 },
  warehouseId: uuid, listingTemplateId: uuid, departmentId: uuid, producerId: uuid,
  productFitments: { type: 'array', items: fitmentInput, description: 'Optional full replacement of fitments, saved atomically with the product. Keep IDs of existing fitments. A non-empty list must have exactly one primary fitment.' },
});
body.required = body.required.filter((field) => !['isManagedByBehemot', 'customSummary', 'customDescription', 'productFitments'].includes(field));
const fields = { ...body.properties };
for (const field of ['warehouseId', 'listingTemplateId', 'departmentId', 'producerId']) {
  delete fields[field];
}

const docs = createCrudDocs({
  path: '/product', name: 'Product', tag: 'Products', entity: 'PRODUCT', body,
  properties: {
    ...fields,
    ean: { ...fields.ean, nullable: true },
    includePhotosInDescription: { type: 'boolean', nullable: true },
    bolmaSyncStatus: { type: 'string', enum: ['PENDING', 'FAILED', 'SYNCED'], readOnly: true, nullable: true },
    deletionStatus: { type: 'string', enum: ['PENDING', 'FAILED'], nullable: true, readOnly: true },
    deletionError: { ...text, nullable: true, readOnly: true },
    bolmaLastError: { ...text, readOnly: true, nullable: true },
    canRetryBolmaUpdate: { type: 'boolean', readOnly: true, description: 'A failed update or a pending write older than two minutes can be retried.' },
    bolmaListings: { type: 'array', readOnly: true, items: object({
      id: uuid, externalId: text, categoryId: text, fitmentIds: { type: 'array', items: uuid },
    }) },
    isLegacy: { type: 'boolean', readOnly: true, description: 'Imported product origin. Retained after panel edits.' },
    contentVersion: { type: 'integer', minimum: 0, readOnly: true },
    priceInListingContent: { type: 'boolean', readOnly: true, description: 'The listing template embeds the price in its title or description.' },
    quantity: { type: 'integer', minimum: 0, nullable: true },
    side: { ...fields.side, nullable: true },
    warehouseLocation: { ...text, nullable: true },
    price: { ...decimalResponse, nullable: true }, weight: { ...decimalResponse, example: '2.265', description: 'Weight in kg, up to three decimal places.', nullable: true }, length: { ...decimalResponse, nullable: true },
    width: { ...decimalResponse, nullable: true }, height: { ...decimalResponse, nullable: true },
    title: { ...text, nullable: true }, summary: { ...text, nullable: true },
    description: { ...text, nullable: true }, listingContentError: { ...text, nullable: true },
    warehouse: { ...namedRelation, nullable: true }, listingTemplate: { ...namedRelation, nullable: true },
    department: { ...departmentRelation, nullable: true }, producer: { ...namedRelation, nullable: true },
    primaryFitment: { ...fitment, nullable: true }, productFitments: { type: 'array', items: fitment },
    externalListings: { type: 'array', items: object({
      id: uuid, integrationId: uuid, integration: object({ id: uuid, name: text, isEnabled: { type: 'boolean' } }),
      fitmentIds: { type: 'array', items: uuid },
      canRetryUpdate: { type: 'boolean', readOnly: true, description: 'Product details include a failed update available for retry.' },
      lastSyncedContentVersion: { type: 'integer', minimum: 1, nullable: true }, channel: { ...text, enum: ['ALLEGRO', 'EMAG', 'ERLI', 'PRESTASHOP'] },
      externalId: { ...text, nullable: true }, syncStatus: { ...text, enum: ['PENDING', 'SYNCED', 'FAILED'], description: 'Explicit operation status. A successful offer import is SYNCED with lastSyncedContentVersion left null; PENDING is reserved for an explicitly queued operation.' },
      externalUrl: { ...text, format: 'uri', nullable: true, description: 'Public offer URL supplied by the marketplace adapter. Null if unavailable.' },
      publicationStatus: { ...text, enum: ['UNKNOWN', 'INACTIVE', 'ACTIVATING', 'ACTIVE', 'ENDED'], description: 'Last imported publication status, independent of content synchronization. Historical links start as UNKNOWN.' },
      lastImportedAt: { ...text, format: 'date-time', nullable: true, description: 'When offer metadata was last read from the marketplace and stored successfully. Null for historical links until imported.' },
      lastSyncedAt: { ...text, format: 'date-time', nullable: true }, lastError: { ...text, nullable: true },
    }) },
  },
  description: 'The listing template must belong to the selected department. Active products have unique SKU; EAN may repeat. Fitments may specify only a brand, a model or a generation; parent IDs are normalized and validated. Removing a fitment linked to an active external listing is forbidden. Existing vehicle assignments on Behemot-managed non-legacy products must be retained. Listing content is rendered from the template, with optional custom summary and description; rendering failures are returned in listingContentError. Without a template, customName, customSummary and customDescription are returned as content, with missing values left null and HTML sanitized. Import allows incomplete products. A panel save preserves the imported-origin flag and atomically increments contentVersion. Fitment edits increment the version regardless of product origin. A product and its fitments may have multiple external listings on the same integration account and channel. Each external offer identity is unique within its integration account.',
  deleteDescription: 'For imported products (isLegacy), soft-deletes the product and its local relations in Behemot only. Offers and products in external systems remain in place. For other products, Behemot deletes Allegro drafts, ends published Allegro offers, archives ERLI offers, marks eMAG offers and drafts as End of Life (status 2) and deletes PrestaShop offers and linked Bolma products before local deletion. Processing external links requires the integration update privilege. Confirmed outcomes are saved locally as they happen, including when a later operation fails. A retry rechecks the remaining links. Deletion blocks edits and publication. Retry DELETE after an interrupted or partially failed deletion (deletionStatus FAILED). Returns a conflict if an offer is still syncing or if a required external operation cannot be confirmed.',
});

const multipart = {
  schema: {
    type: 'object',
    required: ['data'],
    properties: {
      data: { type: 'string', description: 'JSON-encoded ProductInput. Existing image URLs are retained; uploaded files are appended.' },
      productPhotoes: { type: 'array', maxItems: 20, items: { type: 'string', format: 'binary' } },
      descProductPhotoes: { type: 'array', maxItems: 20, items: { type: 'string', format: 'binary' } },
    },
  },
};
const draftSettings = object({
  integrationId: uuid, categoryId: text, shippingRateId: text,
  parameters: { type: 'array', maxItems: 500, items: object({
    id: text,
    value: { type: 'object', properties: {
      values: { type: 'array', items: text }, valuesIds: { type: 'array', items: text },
      rangeValue: object({ from: text, to: text }),
    } },
  }) },
});
draftSettings.required = ['integrationId', 'categoryId', 'parameters'];
const translatedListing = object({ title: text, description: text });
docs.schemas.EmagListingTranslations = object({
  RO: translatedListing, HU: translatedListing, BG: translatedListing,
});
const listingCreation = object({
  includePhotosInDescription: { type: 'boolean', deprecated: true },
  integrations: { type: 'array', minItems: 1, items: draftSettings },
  emagTranslations: { type: 'array', minItems: 1, items: object({
    carModelId: uuid, carGenerationId: { ...uuid, nullable: true },
    translations: ref('EmagListingTranslations'),
  }) },
});
listingCreation.required = ['integrations'];
docs.schemas.ProductCreateInput = {
  ...body,
  properties: {
    ...body.properties,
    includePhotosInDescription: { type: 'boolean', description: 'Include product photos in Allegro and ERLI listing descriptions.' },
    bolmaPublication: object({
      fitments: { type: 'array', minItems: 1, items: object({
        carModelId: uuid, carGenerationId: { ...uuid, nullable: true },
        category: { oneOf: [
          object({ action: { ...text, enum: ['select'] }, categoryId: { ...text, pattern: '^(001001|001004)[0-9]{6}$' } }),
          object({ action: { ...text, enum: ['create'] }, branchId: { ...text, enum: ['001001', '001004'] } }),
        ] },
      }) },
      length: dimension, weight,
    }),
    quantity: { type: 'integer', minimum: 0, maximum: 2147483647 },
    listingCreation,
  },
};
docs.paths['/product'].post.description = 'Optional listingCreation requires INTEGRATION:UPDATE, product quantity and at least one fitment. Selected accounts must have their required publication defaults configured. Supply shippingRateId for each account with requiresListingShippingRate. Saves the local product and queues one inactive listing draft per integration and fitment. Optional bolmaPublication requires INTEGRATION:UPDATE and creates one Bolma entry per product fitment. All fitments must be supplied with distinct categories. Length in cm and weight in kg are shared.';
docs.paths['/product'].post.responses[502] = response('Bolma catalogue write failed.', ref('ErrorResponse'));
docs.paths['/product'].post.requestBody = { required: true, content: {
  ...json(ref('ProductCreateInput')),
  'multipart/form-data': { schema: { ...multipart.schema, properties: {
    ...multipart.schema.properties,
    data: { ...multipart.schema.properties.data, description: 'JSON-encoded ProductCreateInput. Existing image URLs are retained; uploaded files are appended.' },
  } } },
} };
docs.schemas.ProductInput.properties.includePhotosInDescription = docs.schemas.ProductCreateInput.properties.includePhotosInDescription;
docs.schemas.ProductInput.properties.bolmaPublication = docs.schemas.ProductCreateInput.properties.bolmaPublication;
docs.schemas.ProductInput.properties.listingCreation = {
  type: 'object', required: ['integrations'],
  properties: { integrations: listingCreation.properties.integrations, emagTranslations: listingCreation.properties.emagTranslations },
};
docs.schemas.ProductInput.properties.listingChanges = {
  type: 'array', description: 'One change per linked offer. Use the channel-specific parameter format of the listing editor.',
  items: object({
    listingId: uuid,
    input: { oneOf: [
      object({ allegro: { type: 'object', description: 'categoryId or parameters with parametersCategoryId.' } }),
      object({ erli: { type: 'object', description: 'parameters with categoryId, version and changes.' } }),
      object({ emag: { type: 'object', description: 'version and parameters for approved documentation owned by this seller.' } }),
    ] },
  }),
};
docs.paths['/product/{id}'].put.description = 'Managed non-legacy products keep their SKU and stock. Price changes require PLN pricing. Rendered titles and descriptions are recalculated per fitment, including embedded prices. Changes to content, images, price or listing settings on linked offers require INTEGRATION:UPDATE. Check syncStatus and lastError on each listing until confirmed.';
docs.paths['/product/{id}'].put.description += ' New fitments require INTEGRATION:UPDATE and one shared set of draft settings per enabled Allegro, ERLI and eMAG account. Supply eMAG translations for new fitments only. Bolma can be enabled on edit. Include every unlinked fitment in bolmaPublication when enabling Bolma or adding fitments to a product already in Bolma.';
docs.paths['/product/{id}'].put.description += ' With INTEGRATION:UPDATE, saving retries failed updates and draft creation on enabled accounts with saved settings, verifies linked drafts and retries pending Bolma changes.';
docs.paths['/product/{id}'].put.requestBody.content['multipart/form-data'] = multipart;
docs.paths['/product/{id}/listing-errors'] = {
  get: {
    tags: ['Products'], security: [{ cookieAuth: [] }],
    summary: 'Get listing errors (PRODUCT:READ)',
    parameters: [idParameter()],
    responses: { ...errors, 200: response('Errors by listing ID.', {
      type: 'object', additionalProperties: object({ original: text, polish: { ...text, nullable: true } }),
    }) },
  },
};
docs.paths['/product/{id}/bolma/retry'] = {
  post: {
    tags: ['Products'], security: [{ cookieAuth: [] }],
    summary: 'Retry the saved update for all Bolma entries (PRODUCT:READ, PRODUCT:UPDATE, INTEGRATION:UPDATE)',
    parameters: [idParameter()],
    responses: { ...errors, 200: response('Check bolmaSyncStatus and bolmaLastError on the returned product.', ref('Product')) },
  },
};
docs.paths['/product/{id}/listings/{listingId}/draft-settings'] = {
  get: {
    tags: ['Products'], security: [{ cookieAuth: [] }],
    summary: 'Check saved draft settings (PRODUCT:READ, PRODUCT:UPDATE, INTEGRATION:UPDATE)',
    parameters: [idParameter(), { in: 'path', name: 'listingId', required: true, schema: uuid }],
    responses: { ...errors, 200: response('Draft settings availability and Allegro reference.', object({
      hasSettings: { type: 'boolean' }, settings: { ...draftSettings, nullable: true }, allegroReference: { ...text, nullable: true },
    })) },
  },
};
docs.paths['/product/{id}/listings/{listingId}/retry'] = {
  post: {
    tags: ['Products'], security: [{ cookieAuth: [] }],
    summary: 'Retry draft creation or verify a failed linked draft (PRODUCT:READ, PRODUCT:UPDATE, INTEGRATION:UPDATE)',
    description: 'For a linked draft this only reads the existing offer. Check syncStatus and lastError in the product response.',
    parameters: [idParameter(), { in: 'path', name: 'listingId', required: true, schema: uuid }],
    requestBody: { required: true, content: json({
      type: 'object', additionalProperties: false, properties: {
        confirmMissingAllegroDraft: { type: 'boolean' }, settings: draftSettings, price: dimension,
      },
    }) },
    responses: { ...errors, 200: response('Product with current listing statuses.', ref('Product')) },
  },
};
docs.paths['/product/{id}/listings/{listingId}/retry-update'] = {
  post: {
    tags: ['Products'], security: [{ cookieAuth: [] }],
    summary: 'Retry or correct a failed linked offer (PRODUCT:READ, PRODUCT:UPDATE, INTEGRATION:UPDATE)',
    description: 'An empty body retries the saved update. Supply input to merge parameter corrections with pending changes. A new category supersedes the previous category parameters. A changed price applies to every linked listing. Resending the current price targets this listing only.',
    requestBody: { content: json({
      type: 'object', additionalProperties: false, properties: {
        price: dimension, input: docs.schemas.ProductInput.properties.listingChanges.items.properties.input,
      },
    }) },
    parameters: [idParameter(), { in: 'path', name: 'listingId', required: true, schema: uuid }],
    responses: { ...errors, 200: response('Product with current listing statuses.', ref('Product')) },
  },
};
const detailsFields = [
  'customName', 'ean', 'oem', 'price', 'side', 'weight', 'length', 'width', 'height',
  'warehouseLocation', 'warehouseId', 'departmentId', 'producerId', 'internalNote',
];
docs.schemas.ProductDetailsUpdate = {
  type: 'object',
  minProperties: 1,
  additionalProperties: false,
  properties: Object.fromEntries(detailsFields.map((field) => [
    field, { ...body.properties[field], ...(['ean', 'oem'].includes(field) ? {} : { nullable: true }) },
  ])),
};
docs.paths['/product/{id}'].patch = {
  tags: ['Products'],
  security: [{ cookieAuth: [] }],
  summary: 'Update catalogue details (PRODUCT:UPDATE)',
  description: 'Saves only supplied catalogue fields. Supply an EAN if the product has no EAN yet. Omitted values are kept. Saving does not update marketplace offers. Managed products with linked offers allow only internalNote and warehouseId here.',
  parameters: [idParameter()],
  requestBody: { required: true, content: json(ref('ProductDetailsUpdate')) },
  responses: { ...errors, 200: response('Product updated.', ref('Product')) },
};

for (const method of ['put', 'patch']) {
  docs.paths['/product/{id}'][method].description += ' SKU, EAN and quantity are fixed after creation for managed non-legacy products. Managed non-legacy products reject edits while listing or Bolma operations are PENDING. Changes to Bolma fields require INTEGRATION:UPDATE and are applied to all linked entries. Check bolmaSyncStatus and bolmaLastError after saving.';
}
const bolmaOption = object({ id: text, label: text });
docs.paths['/product/bolma-categories'] = {
  get: {
    tags: ['Products'],
    security: [{ cookieAuth: [] }],
    summary: 'List Bolma categories and match the main vehicle',
    description: 'Requires PRODUCT:CREATE or PRODUCT:UPDATE, plus INTEGRATION:UPDATE.',
    parameters: [
      { name: 'carModelId', in: 'query', required: true, schema: uuid },
      { name: 'carGenerationId', in: 'query', schema: uuid },
    ],
    responses: { ...errors, 502: response('Bolma catalogue unavailable.', ref('ErrorResponse')),
      200: response('Available categories and optional match.', object({
        categories: { type: 'array', items: bolmaOption }, branches: { type: 'array', items: bolmaOption },
        matchedCategoryId: { ...text, nullable: true },
      })),
    },
  },
};
const previewFields = [
  'customName', 'sku', 'ean', 'oem', 'price', 'side', 'weight', 'length', 'width',
  'height', 'warehouseLocation', 'departmentId', 'producerId', 'listingTemplateId',
];
docs.schemas.ProductListingPreviewInput = object({
  ...Object.fromEntries(previewFields.map((field) => [field, { ...body.properties[field], nullable: false }])),
  quantity: { type: 'integer', minimum: 0, maximum: 2147483647 },
  carModelId: uuid,
  carGenerationId: { ...uuid, nullable: true },
});
docs.paths['/product/preview'] = {
  post: {
    tags: ['Products'],
    security: [{ cookieAuth: [] }],
    summary: 'Preview an offer for a new product',
    description: 'Requires PRODUCT:CREATE or PRODUCT:UPDATE, plus PRODUCT_LISTING_TEMPLATE:READ. Renders a saved template with draft catalogue data and one vehicle fitment. No product or offer is created.',
    requestBody: { required: true, content: json(ref('ProductListingPreviewInput')) },
    responses: { ...errors, 200: response('Rendered listing content.', object({ title: text, summary: text, description: text })) },
  },
};
docs.paths['/product/emag-translations'] = {
  post: {
    tags: ['Products'],
    security: [{ cookieAuth: [] }],
    summary: 'Prepare eMAG translations for a vehicle fitment',
    description: 'Requires PRODUCT:CREATE or PRODUCT:UPDATE, plus PRODUCT_LISTING_TEMPLATE:READ and INTEGRATION:UPDATE. Translates the rendered title and description for one vehicle fitment into Romanian, Hungarian and Bulgarian.',
    requestBody: { required: true, content: json(ref('ProductListingPreviewInput')) },
    responses: {
      ...errors,
      200: response('Translated listing content by market.', ref('EmagListingTranslations')),
      502: { description: 'LibreTranslate did not return a valid translation.' },
      504: { description: 'LibreTranslate timed out.' },
    },
  },
};

module.exports = docs;
