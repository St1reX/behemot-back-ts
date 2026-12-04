import type { MarketplaceAccountsAdapter } from '../accounts/types/accounts.types';
import type { MarketplaceOffersAdapter } from '../offers/types/offers.types';

export interface MarketplaceAdapter {
    accounts: MarketplaceAccountsAdapter;
    offers?: MarketplaceOffersAdapter;
}
