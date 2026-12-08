import { AppError, ErrorNames } from '../../../../errors/errorHandler';

export function throwPrestashopError(error: unknown): never {
    if (error instanceof AppError) throw error;
    throwPrestashopResponseError();
}

export function throwPrestashopResponseError(status?: number, method: 'GET' | 'PATCH' = 'GET', notFoundMessage?: string): never {
    if (status === 404 && notFoundMessage) {
        throw new AppError(ErrorNames.RESOURCE_NOT_FOUND, 404, notFoundMessage);
    }
    if (status === 401 || status === 403) {
        if (method === 'PATCH') {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'PrestaShop odrzucił zmianę. Sprawdź uprawnienie PATCH do zasobu products dla tego klucza API.');
        }
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'PrestaShop odrzucił klucz API. Sprawdź klucz i uprawnienie GET do żądanego zasobu.');
    }
    if (method === 'PATCH' && (status === 405 || status === 501)) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Webservice sklepu odrzucił metodę PATCH. Sprawdź wersję PrestaShop i konfigurację sklepu.');
    }
    if (status === 429) {
        throw new AppError(ErrorNames.TOO_MANY_REQUESTS, 429, 'PrestaShop ograniczył liczbę zapytań. Spróbuj ponownie później.');
    }
    throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'API PrestaShop zwróciło błąd.');
}
