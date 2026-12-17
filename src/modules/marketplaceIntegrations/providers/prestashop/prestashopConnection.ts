import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../types/marketplaceConnection.types';
import { PrestashopConnectionSchema } from './prestashopConnection.schema';

export function requirePrestashopConnection(context: MarketplaceConnectionContext) {
    if (!context.apiKey) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma zapisanego klucza API PrestaShop.');
    }
    const parsed = PrestashopConnectionSchema.safeParse({ baseUrl: context.baseUrl, apiKey: context.apiKey });
    if (!parsed.success) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma poprawnego adresu HTTPS sklepu lub klucza API PrestaShop.');
    }
    return parsed.data;
}

export function requirePrestashopShopConnection(context: MarketplaceConnectionContext) {
    const connection = requirePrestashopConnection(context);
    const shopId = context.externalAccountId;
    if (!shopId || !/^[1-9]\d*$/.test(shopId)) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma poprawnego identyfikatora sklepu PrestaShop. Sprawdź połączenie i odśwież dane konta.');
    }
    return { ...connection, shopId };
}
