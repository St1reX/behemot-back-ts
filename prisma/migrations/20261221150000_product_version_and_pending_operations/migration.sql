BEGIN;

ALTER TABLE "Product" RENAME COLUMN "contentVersion" TO "version";
ALTER TABLE "Product" RENAME CONSTRAINT "Product_contentVersion_check" TO "Product_version_check";
ALTER TABLE "Product" RENAME COLUMN "bolmaPendingUpdate" TO "bolmaPendingFields";

UPDATE "Product"
SET "bolmaPendingFields" = (SELECT jsonb_agg(key ORDER BY key) FROM jsonb_object_keys("bolmaPendingFields") AS keys(key))
WHERE jsonb_typeof("bolmaPendingFields") = 'object';

ALTER TABLE "ProductExternalListing" ADD COLUMN "pendingOperation" JSONB;

WITH operations AS (
    SELECT id,
        CASE WHEN "marketplaceSnapshot" #>> '{confirmedFields,category}' = 'true'
                  AND "marketplaceSnapshot" #> '{draftCreation,settings}' IS NOT NULL
                  AND jsonb_typeof("marketplaceSnapshot"->'category') = 'string'
             THEN jsonb_set("marketplaceSnapshot"->'draftCreation', '{settings,categoryId}', "marketplaceSnapshot"->'category')
             ELSE "marketplaceSnapshot"->'draftCreation' END AS draft,
        "marketplaceSnapshot"->'pendingUpdate' AS pending
    FROM "ProductExternalListing"
    WHERE "marketplaceSnapshot" ?| ARRAY['draftCreation', 'pendingUpdate']
)
UPDATE "ProductExternalListing" AS listing
SET "pendingOperation" =
    CASE WHEN draft IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('draftCreation', draft) END ||
    CASE WHEN pending IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('pendingUpdate',
        (pending - 'contentVersion' - 'verifyDraft') || jsonb_build_object('version', pending->'contentVersion')) END
FROM operations WHERE listing.id = operations.id;

ALTER TABLE "ProductExternalListing"
    DROP COLUMN "marketplaceSnapshot",
    DROP COLUMN "lastSyncedContentVersion";

COMMIT;
