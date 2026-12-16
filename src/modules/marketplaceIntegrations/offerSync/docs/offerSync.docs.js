const { object, text, uuid } = require('../../../../swagger/docs/crudDocs');
const nullableText = { ...text, nullable: true };
const date = { type: 'string', format: 'date-time' };
const syncCounters = object(Object.fromEntries(['created', 'existing', 'missingSku', 'unmatched', 'conflict']
    .map((key) => [key, { type: 'integer', minimum: 0 }])));
const syncProgress = {
    processed: { type: 'integer', minimum: 0 }, total: { type: 'integer', minimum: 0, nullable: true }, counts: syncCounters,
    categories: {
        type: 'object',
        required: ['processed', 'pages'],
        properties: {
            processed: { type: 'integer', minimum: 0 },
            pages: { type: 'integer', minimum: 0 },
            remainingBranches: { type: 'integer', minimum: 0 },
            reused: { type: 'boolean' },
        },
    },
};

module.exports = {
    schemas: {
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
