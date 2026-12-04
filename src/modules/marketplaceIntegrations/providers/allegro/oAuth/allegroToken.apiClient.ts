import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import { parseAllegroTokenResponse } from '../allegro.response';

export class AllegroTokenApiClient {
    static async refreshTokens(refreshToken: string, clientId: string, clientSecret: string) {
        const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken });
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
