ALTER TABLE "Product"
    ADD COLUMN "deletionStartedAt" TIMESTAMP(3),
    ADD COLUMN "deletionError" TEXT;

ALTER TABLE "ProductExternalListing" ADD COLUMN "mutationStartedAt" TIMESTAMP(3);
