import { IntegrationEnvironment } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { EmagConnectionSchema } from '../../../providers/emag/emagConnection.schema';
import type { MarketplaceOffersAdapter, MarketplaceListingsPage, MarketplaceListingsPageOptions } from '../../types/offers.types';
import { EmagOffersApiClient } from './emagOffers.apiClient';
import { EmagOffersQuerySchema } from './emagOffers.schema';

const publicBaseUrls = {
    RO: 'https://www.emag.ro',
    BG: 'https://www.emag.bg',
    HU: 'https://www.emag.hu',
};

export class EmagOffersAdapter implements MarketplaceOffersAdapter {
    async getListings(context: MarketplaceConnectionContext, options: MarketplaceListingsPageOptions = {}): Promise<MarketplaceListingsPage> {
        const { baseUrl, market, username, password } = this.ensureConnectionConfiguration(context);
        const query = EmagOffersQuerySchema.parse(options);
        const page = await EmagOffersApiClient.getOffers(baseUrl, username, password, query);
        const nextOffset = query.offset + page.results.length;

        return {
            listings: page.results.map((offer) => ({
                externalId: offer.id,
                externalReference: offer.part_number ?? null,
                externalUrl: offer.part_number_key
                    ? `${publicBaseUrls[market]}/product/pd/${encodeURIComponent(offer.part_number_key)}/`
                    : null,
                publicationStatus: offer.status === 1 ? 'ACTIVE' : offer.status === 2 ? 'ENDED' : 'INACTIVE',
            })),
            totalCount: null,
            nextOffset: page.results.length === query.limit ? nextOffset : null,
        };
    }

    private ensureConnectionConfiguration(context: MarketplaceConnectionContext) {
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
}
