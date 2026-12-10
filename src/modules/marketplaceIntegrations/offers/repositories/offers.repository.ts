import type { ListingPublicationStatus } from '@prisma/client';
import { prisma } from '../../../../config/database';

export class MarketplaceOffersRepository {
    static findMergeListings(integrationId: string, productId: string, listingIds: string[]) {
        return prisma.productExternalListing.findMany({
            where: {
                id: { in: listingIds }, integrationId, productId, externalId: { not: null },
                deletedAt: null, product: { deletedAt: null }, integration: { deletedAt: null, isEnabled: true },
            },
            select: { id: true, publicationStatus: true },
        });
    }

    static updatePublicationStatus(integrationId: string, listingId: string, externalId: string, publicationStatus: ListingPublicationStatus) {
        return prisma.productExternalListing.updateMany({
            where: { id: listingId, integrationId, externalId, publicationStatus: { not: publicationStatus }, deletedAt: null, product: { deletedAt: null }, integration: { deletedAt: null } },
            data: { publicationStatus },
        });
    }

    static findLinkedListing(integrationId: string, listingId: string) {
        return prisma.productExternalListing.findFirst({
            where: { id: listingId, integrationId, deletedAt: null, product: { deletedAt: null }, integration: { deletedAt: null } },
            select: { externalId: true, channel: true },
        });
    }
}
