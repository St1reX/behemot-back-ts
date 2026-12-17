import { IntegrationEnvironment } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../types/marketplaceConnection.types';
import { EmagConnectionSchema } from './emagConnection.schema';

export function requireEmagConnection(context: MarketplaceConnectionContext) {
    if (context.environment !== IntegrationEnvironment.PRODUCTION) {
        throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Środowisko testowe eMAG nie jest jeszcze obsługiwane.');
    }
    const parsed = EmagConnectionSchema.safeParse({
        baseUrl: context.baseUrl,
        market: context.market,
        username: context.username,
        password: context.password,
    });
    if (!parsed.success) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja eMAG nie ma poprawnego adresu API, rynku, e-maila lub hasła.');
    }
    return parsed.data;
}
