BEGIN;

-- Reset local products and dependent records before the full Bolma import.
TRUNCATE TABLE "ProductExternalListingFitment", "ProductExternalListing",
    "ProductCrossReference", "ProductFitment", "Product" RESTRICT;

ALTER TABLE "Product" DROP COLUMN "bolmaProductId";

CREATE TABLE "ProductBolmaListing" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "productId" TEXT NOT NULL REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "externalId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3)
);

CREATE TABLE "ProductBolmaListingFitment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "bolmaListingId" TEXT NOT NULL REFERENCES "ProductBolmaListing"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "productFitmentId" TEXT NOT NULL REFERENCES "ProductFitment"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3)
);

CREATE UNIQUE INDEX "ProductBolmaListing_externalId_key" ON "ProductBolmaListing"("externalId");
CREATE INDEX "ProductBolmaListing_productId_idx" ON "ProductBolmaListing"("productId");
CREATE INDEX "ProductBolmaListing_categoryId_idx" ON "ProductBolmaListing"("categoryId");
CREATE UNIQUE INDEX "ProductBolmaListingFitment_bolmaListingId_productFitmentId_key"
    ON "ProductBolmaListingFitment"("bolmaListingId", "productFitmentId");
CREATE INDEX "ProductBolmaListingFitment_productFitmentId_idx" ON "ProductBolmaListingFitment"("productFitmentId");

COMMIT;
