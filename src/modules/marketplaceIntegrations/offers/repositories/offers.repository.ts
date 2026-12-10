import type { ListingPublicationStatus } from '@prisma/client';
import { prisma } from '../../../../config/database';

export class MarketplaceOffersRepository {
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
