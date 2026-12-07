import { Router } from 'express';
import { requireAuth } from '../../../middlewares/auth/requireAuth';
import { MarketplaceOffersController } from '../offers/offers.controller';
import { marketplaceOffersAccess } from '../offers/access/offers.access';

const router = Router();

router.get(
    '/:id/listings/:listingId',
    requireAuth,
    ...marketplaceOffersAccess.getListingDetails,
    MarketplaceOffersController.getListingDetails,
);

router.post(
    '/:id/listings/synchronize',
    requireAuth,
    ...marketplaceOffersAccess.synchronizeListings,
    MarketplaceOffersController.synchronizeListings,
);

export default router;
