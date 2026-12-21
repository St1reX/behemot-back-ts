BEGIN;

ALTER TABLE "Product" DROP COLUMN "isManagedByBehemot";

ALTER TABLE "ProductExternalListing"
    DROP CONSTRAINT "ProductExternalListing_integrationId_channel_fkey",
    DROP COLUMN "channel";

DROP INDEX "MarketplaceIntegration_id_channel_key";

CREATE UNIQUE INDEX "ProductExternalListing_integrationId_externalId_key"
    ON "ProductExternalListing" ("integrationId", "externalId");

ALTER TABLE "ProductExternalListing"
    ADD CONSTRAINT "ProductExternalListing_integrationId_fkey"
    FOREIGN KEY ("integrationId") REFERENCES "MarketplaceIntegration" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
