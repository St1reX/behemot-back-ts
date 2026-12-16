BEGIN;

CREATE TABLE "MarketplaceListingCategoryCatalogue" (
    "channel" "MarketplaceIntegrationChannel" NOT NULL,
    "scope" TEXT NOT NULL,
    "syncedAt" TIMESTAMP(3),

    CONSTRAINT "MarketplaceListingCategoryCatalogue_pkey" PRIMARY KEY ("channel", "scope")
);

CREATE TEMP TABLE "LatestMarketplaceCategoryCatalogues" ON COMMIT DROP AS
SELECT DISTINCT ON ("channel", "scope") "channel", "scope", "id", "lastCategorySyncAt"
FROM (
    SELECT "channel", "id", "lastCategorySyncAt",
        CASE WHEN "channel" = 'EMAG' THEN "id"
            ELSE "environment"::text || ':' || COALESCE("baseUrl", '')
        END AS "scope"
    FROM "MarketplaceIntegration"
    WHERE "lastCategorySyncAt" IS NOT NULL AND "channel" IN ('ALLEGRO', 'ERLI', 'EMAG')
) AS "catalogues"
ORDER BY "channel", "scope", "lastCategorySyncAt" DESC, "id";

INSERT INTO "MarketplaceListingCategoryCatalogue" ("channel", "scope", "syncedAt")
SELECT "channel", "scope", "lastCategorySyncAt" FROM "LatestMarketplaceCategoryCatalogues";

ALTER TABLE "MarketplaceListingCategory" DROP CONSTRAINT "MarketplaceListingCategory_integrationId_channel_fkey";
ALTER TABLE "MarketplaceListingCategory" DROP CONSTRAINT "MarketplaceListingCategory_pkey";
DROP INDEX "MarketplaceListingCategory_integrationId_channel_parentId_idx";
ALTER TABLE "MarketplaceListingCategory" RENAME COLUMN "integrationId" TO "scope";

DELETE FROM "MarketplaceListingCategory" AS "category"
WHERE NOT EXISTS (
    SELECT 1 FROM "LatestMarketplaceCategoryCatalogues" AS "catalogue"
    WHERE "catalogue"."id" = "category"."scope" AND "catalogue"."channel" = "category"."channel"
);
UPDATE "MarketplaceListingCategory" AS "category" SET "scope" = "catalogue"."scope"
FROM "LatestMarketplaceCategoryCatalogues" AS "catalogue"
WHERE "catalogue"."id" = "category"."scope" AND "catalogue"."channel" = "category"."channel";

ALTER TABLE "MarketplaceListingCategory" ADD CONSTRAINT "MarketplaceListingCategory_pkey" PRIMARY KEY ("channel", "scope", "externalId");
CREATE INDEX "MarketplaceListingCategory_channel_scope_parentId_idx" ON "MarketplaceListingCategory"("channel", "scope", "parentId");
ALTER TABLE "MarketplaceListingCategory" ADD CONSTRAINT "MarketplaceListingCategory_channel_scope_fkey" FOREIGN KEY ("channel", "scope") REFERENCES "MarketplaceListingCategoryCatalogue"("channel", "scope") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MarketplaceIntegration" DROP COLUMN "lastCategorySyncAt";

COMMIT;
