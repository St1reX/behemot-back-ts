import { IntegrationEnvironment } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../types/marketplaceConnection.types';
import { ErliConnectionSchema } from './erliConnection.schema';

export function requireErliConnection(context: MarketplaceConnectionContext) {
    if (!context.apiKey) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma zapisanego tokenu API ERLI.');
    }
    if (context.environment !== IntegrationEnvironment.PRODUCTION) {
        throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Środowisko testowe ERLI nie jest jeszcze obsługiwane.');
    }
    const parsed = ErliConnectionSchema.safeParse({ baseUrl: context.baseUrl, apiKey: context.apiKey });
    if (!parsed.success) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma poprawnego adresu API lub tokenu API ERLI.');
    }
    return parsed.data;
}
