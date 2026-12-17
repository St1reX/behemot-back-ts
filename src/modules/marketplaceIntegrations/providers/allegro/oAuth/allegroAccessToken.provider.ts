import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { decryptSecret, encryptSecret } from '../../../../../shared/utils/secretEncryption';
import { MarketplaceAccountsRepository } from '../../../accounts/repositories/accounts.repository';
import { AllegroConnectionSchema } from '../allegroConnection.schema';
import { AllegroOAuthApiClient } from './allegroOAuth.apiClient';
import type { AllegroTokenIntegration } from './allegroToken.types';

export function requireAllegroIntegrationId(integrationId?: string) {
    if (!integrationId) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Brak identyfikatora integracji Allegro.');
    }
    return integrationId;
}

export class AllegroAccessTokenProvider {
    static async withAccessToken<T>(integrationId: string, operation: (baseUrl: string, accessToken: string) => Promise<T>): Promise<T> {
        let authorization = await this.getAccessToken(integrationId);
        try {
            return await operation(authorization.baseUrl, authorization.accessToken);
        } catch (error) {
            if (!(error instanceof AppError) || error.name !== ErrorNames.AUTHORIZATION_ERROR) throw error;
        }
        authorization = await this.getAccessToken(integrationId, authorization.accessToken);
        return operation(authorization.baseUrl, authorization.accessToken);
    }

    private static getAccessToken(integrationId: string, rejectedToken?: string) {
        return MarketplaceAccountsRepository.withIntegrationLock(integrationId, async (tx) => {
            const integration = this.ensureConnectionConfiguration(
                await MarketplaceAccountsRepository.findForTokenRefresh(integrationId, tx),
            );
            const accessToken = integration.encryptedAccessToken
                ? decryptSecret(integration.encryptedAccessToken, `marketplace:${integrationId}:encryptedAccessToken`)
                : undefined;
            const expiresAt = integration.accessTokenExpiresAt?.getTime() ?? 0;
            if (accessToken && expiresAt > Date.now() + 60_000 && accessToken !== rejectedToken) {
                return { baseUrl: integration.baseUrl, accessToken };
            }
            const credentials = this.ensureRefreshCredentials(integration);
            const connection = AllegroConnectionSchema.safeParse({
                baseUrl: integration.baseUrl,
                clientId: decryptSecret(credentials.encryptedApiKey, `marketplace:${integrationId}:encryptedApiKey`),
                clientSecret: decryptSecret(credentials.encryptedPassword, `marketplace:${integrationId}:encryptedPassword`),
            });
            if (!connection.success) {
                throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja Allegro nie ma poprawnych danych aplikacji. Połącz konto ponownie.');
            }
            const refreshToken = decryptSecret(credentials.encryptedRefreshToken, `marketplace:${integrationId}:encryptedRefreshToken`);
            const issuedAt = Date.now();
            const tokens = await AllegroOAuthApiClient.refreshTokens(refreshToken, connection.data.clientId, connection.data.clientSecret);
            await MarketplaceAccountsRepository.updateTokens(integrationId, {
                encryptedAccessToken: encryptSecret(tokens.access_token, `marketplace:${integrationId}:encryptedAccessToken`),
                encryptedRefreshToken: encryptSecret(tokens.refresh_token, `marketplace:${integrationId}:encryptedRefreshToken`),
                accessTokenExpiresAt: new Date(issuedAt + tokens.expires_in * 1000),
            }, tx);
            return { baseUrl: integration.baseUrl, accessToken: tokens.access_token };
        });
    }

    private static ensureConnectionConfiguration(integration: AllegroTokenIntegration | null) {
        if (!integration || integration.channel !== 'ALLEGRO') {
            throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono integracji Allegro.');
        }
        if (integration.environment !== 'PRODUCTION') {
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Środowisko testowe Allegro nie jest jeszcze obsługiwane.');
        }
        const baseUrl = AllegroConnectionSchema.shape.baseUrl.safeParse(integration.baseUrl);
        if (!baseUrl.success) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja Allegro nie ma poprawnego adresu API.');
        }
        return { ...integration, baseUrl: baseUrl.data };
    }

    private static ensureRefreshCredentials(integration: AllegroTokenIntegration) {
        if (!integration.encryptedApiKey || !integration.encryptedPassword || !integration.encryptedRefreshToken) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja Allegro nie ma danych potrzebnych do odświeżenia tokenu. Połącz konto ponownie.');
        }
        return {
            encryptedApiKey: integration.encryptedApiKey,
            encryptedPassword: integration.encryptedPassword,
            encryptedRefreshToken: integration.encryptedRefreshToken,
        };
    }
}
