import { AppError, ErrorNames } from '../../../../errors/errorHandler';

export function throwEmagError(error: unknown): never {
    if (error instanceof AppError) throw error;
    throwEmagResponseError();
}

export function throwEmagResponseError(status?: number, isError = false, details?: string): never {
    if (status === 401 || status === 403) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'eMAG odrzucił dostęp. Sprawdź e-mail, hasło, uprawnienia API i dozwolone IP serwera.');
    }
    if (status === 429) {
        throw new AppError(ErrorNames.TOO_MANY_REQUESTS, 429, 'eMAG ograniczył liczbę zapytań. Spróbuj ponownie później.');
    }
    if (isError) {
        throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502,
            details ?? 'eMAG zgłosił błąd podczas przetwarzania żądania. Sprawdź konfigurację integracji lub spróbuj ponownie później.');
    }
    if (status !== undefined && status >= 400 && status < 500 && status !== 408) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422,
            details ? `eMAG odrzucił żądanie. ${details}` : 'eMAG odrzucił żądanie. Sprawdź konfigurację integracji i parametry żądania.');
    }
    throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502,
        status === undefined ? 'API eMAG zwróciło błąd.' : `API eMAG zwróciło błąd HTTP ${status}.`);
}
