ALTER TABLE "Product"
    ADD COLUMN "bolmaSyncStatus" "IntegrationSyncStatus",
    ADD COLUMN "bolmaLastError" TEXT,
    ADD COLUMN "bolmaPendingUpdate" JSONB;
