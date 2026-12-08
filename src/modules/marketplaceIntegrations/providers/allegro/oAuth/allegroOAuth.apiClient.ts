import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { parseAllegroTokenResponse } from '../allegro.response';

export class AllegroOAuthApiClient {
    static getAuthorizationUrl(clientId: string, state: string, redirectUri: string) {
        const url = new URL('https://allegro.pl/auth/oauth/authorize');
        url.search = new URLSearchParams({
            response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
            scope: 'allegro:api:profile:read allegro:api:sale:offers:read allegro:api:sale:offers:write', prompt: 'confirm', state,
        }).toString();
        return url.toString();
    }

    static refreshTokens(refreshToken: string, clientId: string, clientSecret: string) {
        return this.requestTokens(clientId, clientSecret, new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }));
    }

    static exchangeCode(code: string, clientId: string, clientSecret: string, redirectUri: string) {
        return this.requestTokens(clientId, clientSecret, new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }));
    }

    private static async requestTokens(clientId: string, clientSecret: string, body: URLSearchParams) {
        let response: Response;
        try {
            response = await fetch('https://allegro.pl/auth/oauth/token', {
                method: 'POST',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/x-www-form-urlencoded',
                    Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
                    'User-Agent': 'Behemot/1.0',
                },
                body,
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
        } catch {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Nie udało się połączyć z Allegro.');
        }
        return parseAllegroTokenResponse(response);
    }
}
