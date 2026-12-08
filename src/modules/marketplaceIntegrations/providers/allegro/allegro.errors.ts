import { z } from 'zod';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';

export const AllegroValidationMessageSchema = z.object({ code: z.string(), userMessage: z.string().nullish() });
const publicationErrorsSchema = z.object({ errors: z.array(AllegroValidationMessageSchema) });

export function throwAllegroError(error: unknown): never {
    if (error instanceof AppError) throw error;

    throwAllegroResponseError();
}

export function throwAllegroResponseError(status?: number, notFoundMessage?: string): never {
    if (status === 404 && notFoundMessage) {
        throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, notFoundMessage);
    }
    if (status === 401) {
        throw new AppError(
            ErrorNames.AUTHORIZATION_ERROR,
            422,
            'Allegro odrzuciło autoryzację. Połącz konto ponownie.',
        );
    }
    if (status === 400 || status === 403) {
        throw new AppError(
            ErrorNames.VALIDATION_ERROR,
            422,
            'Allegro odrzuciło żądanie. Sprawdź konfigurację i uprawnienia konta.',
        );
    }
    if (status === 429) {
        throw new AppError(
            ErrorNames.TOO_MANY_REQUESTS,
            429,
            'Allegro ograniczyło liczbę zapytań. Spróbuj ponownie później.',
        );
    }
    throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'API Allegro zwróciło błąd.');
}

export async function readAllegroPublicationError(response: Response) {
    if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        return 'Nie znaleziono operacji w Allegro. Odczytano aktualny status oferty; żądana zmiana nie została potwierdzona.';
    }
    const parsed = publicationErrorsSchema.safeParse(await response.json().catch(() => undefined));
    return parsed.success
        ? parsed.data.errors.map((error) => error.userMessage || error.code).join('\n')
        : 'Allegro odrzuciło zmianę statusu oferty.';
}

export async function throwAllegroPublicationError(response: Response): Promise<never> {
    if ([400, 409, 422].includes(response.status)) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, await readAllegroPublicationError(response));
    }

    await response.body?.cancel().catch(() => undefined);
    if (response.status === 403) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Brak uprawnień do zmiany ofert Allegro. Połącz konto ponownie i zatwierdź dostęp do odczytu i zapisu ofert.');
    }
    throwAllegroResponseError(response.status, 'Nie znaleziono oferty lub operacji w Allegro.');
}
