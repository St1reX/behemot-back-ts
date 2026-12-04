import { MarketplaceIntegrationChannel } from '@prisma/client';
import { AppError, ErrorNames } from '../../errors/errorHandler';
import type { MarketplaceAdapter } from './types/marketplaceAdapter.types';
import { AllegroAccountsAdapter } from './accounts/adapters/allegro/allegroAccounts.adapter';
import { ErliAccountsAdapter } from './accounts/adapters/erli/erliAccounts.adapter';
import { EmagAccountsAdapter } from './accounts/adapters/emag/emagAccounts.adapter';
import { PrestashopAccountsAdapter } from './accounts/adapters/prestashop/prestashopAccounts.adapter';
import { AllegroOffersAdapter } from './offers/adapters/allegro/allegroOffers.adapter';
import { ErliOffersAdapter } from './offers/adapters/erli/erliOffers.adapter';
import { PrestashopOffersAdapter } from './offers/adapters/prestashop/prestashopOffers.adapter';
import { EmagOffersAdapter } from './offers/adapters/emag/emagOffers.adapter';

export function createMarketplaceAdapter(channel: MarketplaceIntegrationChannel): MarketplaceAdapter {
    switch (channel) {
        case MarketplaceIntegrationChannel.ALLEGRO:
            return { accounts: new AllegroAccountsAdapter(), offers: new AllegroOffersAdapter() };
        case MarketplaceIntegrationChannel.ERLI:
            return { accounts: new ErliAccountsAdapter(), offers: new ErliOffersAdapter() };
        case MarketplaceIntegrationChannel.EMAG:
            return { accounts: new EmagAccountsAdapter(), offers: new EmagOffersAdapter() };
        case MarketplaceIntegrationChannel.PRESTASHOP:
            return { accounts: new PrestashopAccountsAdapter(), offers: new PrestashopOffersAdapter() };
        default:
            throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Ten kanał integracji nie jest jeszcze obsługiwany.');
    }
}
