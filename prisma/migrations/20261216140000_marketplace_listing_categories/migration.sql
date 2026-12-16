ALTER TABLE "MarketplaceIntegration" ADD COLUMN "lastCategorySyncAt" TIMESTAMP(3);

CREATE TABLE "MarketplaceListingCategory" (
    "integrationId" TEXT NOT NULL,
    "channel" "MarketplaceIntegrationChannel" NOT NULL,
    "externalId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parentId" TEXT,
    "path" TEXT NOT NULL,
    "leaf" BOOLEAN NOT NULL,
    "searchPath" TEXT NOT NULL,

    CONSTRAINT "MarketplaceListingCategory_pkey" PRIMARY KEY ("integrationId", "channel", "externalId")
);

CREATE INDEX "MarketplaceListingCategory_integrationId_channel_parentId_idx" ON "MarketplaceListingCategory"("integrationId", "channel", "parentId");

ALTER TABLE "MarketplaceListingCategory" ADD CONSTRAINT "MarketplaceListingCategory_integrationId_channel_fkey" FOREIGN KEY ("integrationId", "channel") REFERENCES "MarketplaceIntegration"("id", "channel") ON DELETE CASCADE ON UPDATE CASCADE;
