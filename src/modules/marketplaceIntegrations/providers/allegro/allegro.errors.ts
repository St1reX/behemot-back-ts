import { z } from 'zod';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';

export const AllegroValidationMessageSchema = z.object({ code: z.string(), userMessage: z.string().nullish() });
const allegroErrorsSchema = z.object({ errors: z.array(AllegroValidationMessageSchema) });
const externalErrorMessage = 'API Allegro zwróciło błąd.';

export function throwAllegroError(error: unknown): never {
    if (error instanceof AppError) throw error;

    throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, externalErrorMessage);
}

export async function readAllegroResponseError(response: Response): Promise<AppError> {
    if ([400, 409, 422].includes(response.status)) {
        const parsed = allegroErrorsSchema.safeParse(await response.json().catch(() => undefined));
        const messages = parsed.success
            ? parsed.data.errors.map(({ userMessage, code }) => userMessage?.trim() || code).filter(Boolean).join('\n')
            : '';
        return new AppError(ErrorNames.VALIDATION_ERROR, 422, messages || 'Allegro odrzuciło żądanie. Sprawdź przesłane dane.');
    }

    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401) {
        return new AppError(
            ErrorNames.AUTHORIZATION_ERROR,
            422,
            'Allegro odrzuciło autoryzację. Połącz konto ponownie.',
        );
    }
    if (response.status === 403) {
        return new AppError(
            ErrorNames.VALIDATION_ERROR,
            422,
            'Allegro odrzuciło dostęp. Sprawdź uprawnienia konta i w razie potrzeby połącz je ponownie.',
        );
    }
    if (response.status === 404) {
        return new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono żądanego zasobu w Allegro.');
    }
    if (response.status === 429) {
        return new AppError(
            ErrorNames.TOO_MANY_REQUESTS,
            429,
            'Allegro ograniczyło liczbę zapytań. Spróbuj ponownie później.',
        );
    }
    return new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, externalErrorMessage);
}
