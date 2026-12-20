import type { ListingPublicationStatus, MarketplaceIntegrationChannel, Prisma } from '@prisma/client';
import { prisma } from '../../../../config/database';

export class MarketplaceOffersRepository {
    static findCategoryCatalogue(channel: MarketplaceIntegrationChannel, scope: string) {
        return prisma.marketplaceListingCategoryCatalogue.findUnique({
            where: { channel_scope: { channel, scope } },
            select: { syncedAt: true },
        });
    }

    static countListingCategories(channel: MarketplaceIntegrationChannel, scope: string) {
        return prisma.marketplaceListingCategory.count({ where: { channel, scope } });
    }

    static findListingCategories(channel: MarketplaceIntegrationChannel, scope: string, phrase: string, parentId: string | null) {
        return prisma.marketplaceListingCategory.findMany({
            where: {
                channel, scope,
                ...(phrase ? { searchPath: { contains: phrase.replace(/[\\%_]/g, '\\$&') } } : { parentId }),
            },
            select: { externalId: true, name: true, parentId: true, path: true, leaf: true },
        });
    }

    static findMergeListings(integrationId: string, productId: string, listingIds: string[]) {
        return prisma.productExternalListing.findMany({
            where: {
                id: { in: listingIds }, integrationId, productId, externalId: { not: null },
                deletedAt: null, product: { deletedAt: null }, integration: { deletedAt: null, isEnabled: true },
            },
            select: { id: true, publicationStatus: true },
        });
    }

    static updatePublicationStatus(integrationId: string, listingId: string, externalId: string, publicationStatus: ListingPublicationStatus, externalUrl?: string | null) {
        const changes: Prisma.ProductExternalListingWhereInput[] = [{ publicationStatus: { not: publicationStatus } }];
        if (externalUrl !== undefined) changes.push({ externalUrl: { not: externalUrl } });
        if (externalUrl) changes.push({ externalUrl: null });
        return prisma.productExternalListing.updateMany({
            where: { id: listingId, integrationId, externalId, OR: changes, deletedAt: null, product: { deletedAt: null }, integration: { deletedAt: null } },
            data: { publicationStatus, externalUrl },
        });
    }

    static updateMarketplaceSnapshot(integrationId: string, listingId: string, externalId: string, patch: Prisma.InputJsonObject) {
        return prisma.$executeRaw`
            UPDATE "ProductExternalListing"
            SET "marketplaceSnapshot" = COALESCE("marketplaceSnapshot", '{}'::jsonb)
                    || ${JSON.stringify(patch)}::jsonb
                    || jsonb_build_object('confirmedFields',
                        COALESCE("marketplaceSnapshot"->'confirmedFields', '{}'::jsonb)
                        || ${JSON.stringify(Object.fromEntries(Object.keys(patch).map((field) => [field, true])))}::jsonb),
                "updatedAt" = CURRENT_TIMESTAMP
            WHERE "id" = ${listingId} AND "integrationId" = ${integrationId} AND "externalId" = ${externalId}
                AND "deletedAt" IS NULL
                AND EXISTS (SELECT 1 FROM "Product" WHERE "id" = "ProductExternalListing"."productId" AND "deletedAt" IS NULL
                    AND (NOT "isLegacy" OR "isManagedByBehemot"))
        `;
    }

    static findLinkedListing(integrationId: string, listingId: string) {
        return prisma.productExternalListing.findFirst({
            where: { id: listingId, integrationId, deletedAt: null, product: { deletedAt: null }, integration: { deletedAt: null } },
            select: { externalId: true, channel: true, product: { select: { isLegacy: true, isManagedByBehemot: true } } },
        });
    }
}
