import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { AllegroOAuthErrorSchema, AllegroTokenSchema } from './oAuth/allegroToken.schema';
import type { ZodType, ZodTypeDef } from 'zod';
import { throwAllegroResponseError } from './allegro.errors';

export async function parseAllegroResponse<T>(response: Response, schema: ZodType<T, ZodTypeDef, unknown>, notFoundMessage?: string): Promise<T> {
    if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throwAllegroResponseError(response.status, notFoundMessage);
    }

    return schema.parse(await response.json());
}

export async function parseAllegroTokenResponse(response: Response) {
    let responseBody: unknown;
    try {
        if (response.ok) {
            responseBody = await response.json();
        } else if (response.status === 400 || response.status === 401) {
            responseBody = await response.json().catch(() => undefined);
        } else {
            await response.body?.cancel();
        }
    } catch {
        throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Nie udało się połączyć z Allegro.');
    }

    if (!response.ok) {
        const oauthError = AllegroOAuthErrorSchema.safeParse(responseBody);
        if (oauthError.success && oauthError.data.error === 'invalid_grant') {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Allegro odrzuciło kod lub token odświeżania. Połącz konto ponownie.');
        }
        if (oauthError.success && oauthError.data.error === 'invalid_client') {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Allegro odrzuciło dane aplikacji. Sprawdź Client ID i Client Secret.');
        }
        if (response.status === 400 || response.status === 401 || response.status === 403) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Allegro odrzuciło autoryzację. Sprawdź konfigurację aplikacji i połącz konto ponownie.');
        }
        throwAllegroResponseError(response.status);
    }

    const parsed = AllegroTokenSchema.safeParse(responseBody);
    if (!parsed.success) {
        throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Allegro zwróciło nieprawidłową odpowiedź autoryzacji.');
    }
    return parsed.data;
}
