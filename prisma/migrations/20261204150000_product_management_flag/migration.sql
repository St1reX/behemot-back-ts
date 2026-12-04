-- Existing products and future imports stay unmanaged until explicitly configured.
ALTER TABLE "Product" ADD COLUMN "isManagedByBehemot" BOOLEAN NOT NULL DEFAULT false;
