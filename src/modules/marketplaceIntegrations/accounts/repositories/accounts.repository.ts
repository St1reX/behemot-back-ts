import { IntegrationEnvironment, Prisma, type MarketplaceIntegrationChannel } from '@prisma/client';
import { prisma } from '../../../../config/database';
import type { PreparedMarketplaceConfiguration } from '../types/accounts.types';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';

const integrationSelect = {
    id: true,
    name: true,
    channel: true,
    baseUrl: true,
    externalAccountId: true,
    externalUsername: true,
    environment: true,
    market: true,
    isEnabled: true,
    status: true,
    accessTokenExpiresAt: true,
    lastConnectionCheckAt: true,
    lastSuccessfulSyncAt: true,
    lastErrorAt: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.MarketplaceIntegrationSelect;

export class MarketplaceAccountsRepository {
    static findPublicationDefaults(id: string, tx: Prisma.TransactionClient = prisma) {
        return tx.marketplaceIntegration.findFirst({
            where: { id, deletedAt: null },
            select: { channel: true, publicationDefaults: true },
        });
    }

    static updatePublicationDefaults(id: string, channel: MarketplaceIntegrationChannel, publicationDefaults: Prisma.InputJsonObject, tx: Prisma.TransactionClient) {
        return tx.marketplaceIntegration.update({
            where: { id, channel, deletedAt: null },
            data: { publicationDefaults },
            select: { publicationDefaults: true },
        });
    }

    static findExisting(configuration: PreparedMarketplaceConfiguration) {
        return prisma.marketplaceIntegration.findFirst({
            where: {
                channel: configuration.channel,
                environment: IntegrationEnvironment.PRODUCTION,
                market: configuration.market ?? null,
                baseUrl: configuration.baseUrl,
                deletedAt: null,
                ...(configuration.externalAccountId !== null
                    ? {
                          externalAccountId: configuration.externalAccountId,
                      }
                    : {
                          externalUsername: {
                              equals: configuration.externalUsername,
                              mode: 'insensitive',
                          },
                      }),
            },
            select: { id: true },
        });
    }

    static findForConnectionCheck(id: string) {
        return prisma.marketplaceIntegration.findFirst({
            where: { id, deletedAt: null },
            select: { ...integrationSelect, encryptedApiKey: true, encryptedPassword: true },
        });
    }

    static findForTokenRefresh(id: string, tx: Prisma.TransactionClient) {
        return tx.marketplaceIntegration.findFirst({
            where: { id, deletedAt: null },
            select: {
                channel: true,
                environment: true,
                baseUrl: true,
                encryptedApiKey: true,
                encryptedPassword: true,
                encryptedAccessToken: true,
                encryptedRefreshToken: true,
                accessTokenExpiresAt: true,
            },
        });
    }

    static withIntegrationLock<T>(
        id: string,
        operation: (tx: Prisma.TransactionClient) => Promise<T>,
    ) {
        return prisma.$transaction(
            async (tx) => {
                await tx.$executeRaw`SET LOCAL lock_timeout = '10s'`;
                const rows = await tx.$queryRaw<{ id: string }[]>`
                SELECT "id" FROM "MarketplaceIntegration"
                WHERE "id" = ${id} AND "deletedAt" IS NULL
                FOR UPDATE
            `;
                if (!rows.length) {
                    throw new AppError(
                        ErrorNames.RESOURCE_NOT_FOUND,
                        404,
                        'Nie znaleziono integracji.',
                    );
                }
                return operation(tx);
            },
            { timeout: 25_000 },
        );
    }

    static updateTokens(
        id: string,
        tokens: {
            encryptedAccessToken: string;
            encryptedRefreshToken: string;
            accessTokenExpiresAt: Date;
        },
        tx: Prisma.TransactionClient,
    ) {
        return tx.marketplaceIntegration.update({
            where: { id, deletedAt: null },
            data: tokens,
            select: { id: true },
        });
    }

    static updateConnectionCheck(
        id: string,
        data: Pick<
            Prisma.MarketplaceIntegrationUpdateInput,
            | 'name'
            | 'externalAccountId'
            | 'externalUsername'
            | 'settings'
            | 'status'
            | 'lastConnectionCheckAt'
            | 'lastErrorAt'
            | 'lastErrorMessage'
        >,
    ) {
        return prisma.marketplaceIntegration.update({
            where: { id, deletedAt: null },
            data,
            select: integrationSelect,
        });
    }

    static findById(id: string) {
        return prisma.marketplaceIntegration.findFirst({
            where: { id, deletedAt: null },
            select: integrationSelect,
        });
    }

    static updateConfiguration(id: string, configuration: PreparedMarketplaceConfiguration) {
        return prisma.marketplaceIntegration.update({
            where: { id, channel: configuration.channel, deletedAt: null },
            data: { ...configuration, lastErrorAt: null, lastErrorMessage: null },
            select: integrationSelect,
        });
    }

    static softDelete(id: string) {
        return prisma.$transaction(async (tx) => {
            const deletedAt = new Date();
            await tx.marketplaceIntegration.update({
                where: { id, deletedAt: null },
                data: {
                    deletedAt,
                    isEnabled: false,
                    encryptedAccessToken: null,
                    encryptedRefreshToken: null,
                    encryptedApiKey: null,
                    encryptedPassword: null,
                    accessTokenExpiresAt: null,
                },
                select: { id: true },
            });
            await tx.productExternalListingFitment.updateMany({
                where: { externalListing: { integrationId: id }, deletedAt: null },
                data: { deletedAt },
            });
            await tx.productExternalListing.updateMany({
                where: { integrationId: id, deletedAt: null },
                data: { deletedAt },
            });
        });
    }

    static create(id: string, configuration: PreparedMarketplaceConfiguration) {
        return prisma.marketplaceIntegration.create({
            data: { id, ...configuration },
            select: integrationSelect,
        });
    }

    static findAll() {
        return prisma.marketplaceIntegration.findMany({
            where: { deletedAt: null },
            select: { ...integrationSelect, publicationDefaults: true },
            orderBy: [{ channel: 'asc' }, { name: 'asc' }, { id: 'asc' }],
        });
    }
}
