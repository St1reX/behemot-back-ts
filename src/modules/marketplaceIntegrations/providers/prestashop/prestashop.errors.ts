import { AppError, ErrorNames } from '../../../../errors/errorHandler';

export function throwPrestashopError(error: unknown): never {
    if (error instanceof AppError) throw error;
    throwPrestashopResponseError();
}

export function throwPrestashopResponseError(status?: number): never {
    if (status === 400 || status === 422) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'PrestaShop odrzucił przesłane dane. Sprawdź wartości formularza i ustawienia sklepu.');
    }
    if (status === 404) {
        throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, 'Nie znaleziono żądanego zasobu w PrestaShop.');
    }
    if (status === 401 || status === 403) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'PrestaShop odrzucił dostęp. Sprawdź klucz API i jego uprawnienia do żądanego zasobu.');
    }
    if (status === 405 || status === 501) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Webservice sklepu nie obsługuje żądanej metody. Sprawdź wersję i konfigurację PrestaShop.');
    }
    if (status === 429) {
        throw new AppError(ErrorNames.TOO_MANY_REQUESTS, 429, 'PrestaShop ograniczył liczbę zapytań. Spróbuj ponownie później.');
    }
    throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'API PrestaShop zwróciło błąd.');
}
