-- Legacy records retain their origin after editing; content versions are independent.
ALTER TABLE "Product" DROP CONSTRAINT "Product_contentVersion_check";
ALTER TABLE "Product" ADD CONSTRAINT "Product_contentVersion_check" CHECK ("contentVersion" >= 0);

-- Every new listing must explicitly choose its operation status.
ALTER TABLE "ProductExternalListing" ALTER COLUMN "syncStatus" DROP DEFAULT;

-- Repair the previous default only where a completed metadata import is recorded.
-- This does not claim that any product content version was sent to the marketplace.
UPDATE "ProductExternalListing"
SET "syncStatus" = 'SYNCED', "lastError" = NULL
WHERE "deletedAt" IS NULL
    AND "lastImportedAt" IS NOT NULL
    AND "lastSyncedContentVersion" IS NULL
    AND "syncStatus" = 'PENDING';
