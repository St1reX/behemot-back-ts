CREATE TYPE "ListingPublicationStatus" AS ENUM ('UNKNOWN', 'INACTIVE', 'ACTIVATING', 'ACTIVE', 'ENDED');

-- Historical links do not establish publication status or a successful import date.
ALTER TABLE "ProductExternalListing"
    ADD COLUMN "externalUrl" TEXT,
    ADD COLUMN "publicationStatus" "ListingPublicationStatus" NOT NULL DEFAULT 'UNKNOWN',
    ADD COLUMN "lastImportedAt" TIMESTAMP(3);
