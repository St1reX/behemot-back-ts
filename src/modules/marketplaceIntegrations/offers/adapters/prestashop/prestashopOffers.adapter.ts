import { AppError, ErrorNames } from '../../../../../errors/errorHandler';
import type { MarketplaceConnectionContext } from '../../../providers/types/marketplaceConnection.types';
import { PrestashopConnectionSchema } from '../../../providers/prestashop/prestashopConnection.schema';
import type { MarketplaceOffersAdapter, MarketplaceListingsPage, MarketplaceListingsPageOptions } from '../../types/offers.types';
import { PrestashopOffersApiClient } from './prestashopOffers.apiClient';
import { PrestashopOffersQuerySchema } from './prestashopOffers.schema';

export class PrestashopOffersAdapter implements MarketplaceOffersAdapter {
    async getListings(context: MarketplaceConnectionContext, options: MarketplaceListingsPageOptions = {}): Promise<MarketplaceListingsPage> {
        const { baseUrl, apiKey, shopId } = this.ensureConnectionConfiguration(context);
        const query = PrestashopOffersQuerySchema.parse(options);
        const page = await PrestashopOffersApiClient.getOffers(baseUrl, apiKey, shopId, query);
        const nextOffset = query.offset + page.products.length;

        return {
            listings: page.products.map((product) => {
                const isPublished = product.active && product.state;
                const url = new URL('../index.php', baseUrl);
                url.search = new URLSearchParams({ controller: 'product', id_product: product.id }).toString();

                return {
                    externalId: product.id,
                    externalReference: product.reference ?? null,
                    externalUrl: isPublished ? url.toString() : null,
                    publicationStatus: isPublished ? 'ACTIVE' : 'INACTIVE',
                };
            }),
            totalCount: null,
            nextOffset: page.products.length === query.limit ? nextOffset : null,
        };
    }

    private ensureConnectionConfiguration(context: MarketplaceConnectionContext) {
        if (!context.apiKey) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma zapisanego klucza API PrestaShop.');
        }
        const parsed = PrestashopConnectionSchema.safeParse({ baseUrl: context.baseUrl, apiKey: context.apiKey });
        if (!parsed.success) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma poprawnego adresu API lub klucza API PrestaShop.');
        }
        if (!context.externalAccountId || !/^[1-9]\d*$/.test(context.externalAccountId)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Integracja nie ma poprawnego identyfikatora sklepu PrestaShop. Sprawdź połączenie i odśwież dane konta.');
        }
        return { ...parsed.data, shopId: context.externalAccountId };
    }
}
