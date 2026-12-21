import { Router } from 'express';
import { requireAuth } from '../../../middlewares/auth/requireAuth';
import { MarketplaceOffersController } from '../offers/offers.controller';
import { marketplaceOffersAccess } from '../offers/access/offers.access';
import { marketplaceOfferImageUpload } from '../offers/uploads/offers.upload';

const router = Router();

router.post('/:id/emag/offers/:externalId/end-of-life', requireAuth, marketplaceOffersAccess.endEmagOffer, MarketplaceOffersController.endEmagOffer);

router.get('/:id/listing-options/categories', requireAuth, ...marketplaceOffersAccess.prepareListing, MarketplaceOffersController.getListingCreationCategories);
router.get('/:id/listing-options/categories/search', requireAuth, ...marketplaceOffersAccess.prepareListing, MarketplaceOffersController.searchListingCreationCategories);
router.get('/:id/listing-options/categories/:categoryId/parameters', requireAuth, ...marketplaceOffersAccess.prepareListing, MarketplaceOffersController.getListingCreationParameters);
router.get('/:id/listing-options/shipping-rates', requireAuth, ...marketplaceOffersAccess.prepareListing, MarketplaceOffersController.getListingShippingRates);

router.post(
    '/:id/products/:productId/listings/merge',
    requireAuth,
    ...marketplaceOffersAccess.changeListingPublication,
    MarketplaceOffersController.mergeListings,
);

router.get(
    '/:id/listings/:listingId/publication',
    requireAuth,
    ...marketplaceOffersAccess.changeListingPublication,
    MarketplaceOffersController.getListingPublication,
);

router.patch(
    '/:id/listings/:listingId/publication',
    requireAuth,
    ...marketplaceOffersAccess.changeListingPublication,
    MarketplaceOffersController.setListingPublication,
);

router.get(
    '/:id/listings/:listingId/preview',
    requireAuth,
    ...marketplaceOffersAccess.getListingDetails,
    MarketplaceOffersController.getListingPreview,
);

router.get(
    '/:id/listings/:listingId',
    requireAuth,
    ...marketplaceOffersAccess.getListingDetails,
    MarketplaceOffersController.getListingDetails,
);

router.get(
    '/:id/listings/:listingId/edit-options',
    requireAuth,
    ...marketplaceOffersAccess.getListingDetails,
    ...marketplaceOffersAccess.updateListing,
    MarketplaceOffersController.getListingEditOptions,
);

router.get(
    '/:id/listings/:listingId/edit-options/categories',
    requireAuth,
    ...marketplaceOffersAccess.getListingDetails,
    ...marketplaceOffersAccess.updateListing,
    MarketplaceOffersController.getListingEditCategories,
);

router.get(
    '/:id/listings/:listingId/edit-options/features',
    requireAuth,
    ...marketplaceOffersAccess.getListingDetails,
    ...marketplaceOffersAccess.updateListing,
    MarketplaceOffersController.getListingEditFeatures,
);

router.patch(
    '/:id/listings/:listingId',
    requireAuth,
    ...marketplaceOffersAccess.getListingDetails,
    ...marketplaceOffersAccess.updateListing,
    MarketplaceOffersController.updateListing,
);

router.post(
    '/:id/listings/:listingId/images',
    requireAuth,
    ...marketplaceOffersAccess.getListingDetails,
    ...marketplaceOffersAccess.updateListing,
    marketplaceOfferImageUpload,
    MarketplaceOffersController.addListingImage,
);

router.delete(
    '/:id/listings/:listingId/images/:imageId',
    requireAuth,
    ...marketplaceOffersAccess.getListingDetails,
    ...marketplaceOffersAccess.updateListing,
    MarketplaceOffersController.deleteListingImage,
);

export default router;
