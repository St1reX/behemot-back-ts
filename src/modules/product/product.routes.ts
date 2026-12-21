import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth/requireAuth';
import { requirePrivilege } from '../../middlewares/auth/requirePrivilege';
import { ACTIONS } from '../../shared/constants/actions';
import { ENTITIES } from '../../shared/constants/entities';
import { ProductController } from './product.controller';

import { productUpload } from './uploads/product.upload';

const router = Router();

const canCreateProduct = requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.CREATE}`);
const canReadProduct = requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.READ}`);
const canUpdateProduct = requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.UPDATE}`);
const canPrepareProductListing = requirePrivilege([`${ENTITIES.PRODUCT}:${ACTIONS.CREATE}`, `${ENTITIES.PRODUCT}:${ACTIONS.UPDATE}`]);
const canReadListingTemplates = requirePrivilege(`${ENTITIES.PRODUCT_LISTING_TEMPLATE}:${ACTIONS.READ}`);
const canUpdateIntegrations = requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`);

router.use(requireAuth);

router.get('/', canReadProduct, ProductController.getProducts);
router.get('/bolma-categories', canPrepareProductListing, canUpdateIntegrations, ProductController.getBolmaCategories);
router.get(
    '/:id',
    canReadProduct,
    ProductController.getProduct,
);
router.get('/:id/listing-errors', canReadProduct, ProductController.getListingErrors);
router.post('/:id/bolma/retry', canReadProduct, canUpdateProduct, canUpdateIntegrations, ProductController.retryBolmaUpdate);
router.get('/:id/listings/:listingId/draft-settings', canReadProduct, canUpdateProduct, canUpdateIntegrations, ProductController.getListingDraftSettings);
router.post('/:id/listings/:listingId/retry', canReadProduct, canUpdateProduct, canUpdateIntegrations, ProductController.retryListingDraft);
router.post('/:id/listings/:listingId/retry-update', canReadProduct, canUpdateProduct, canUpdateIntegrations, ProductController.retryListingUpdate);
router.post(
    '/preview',
    canPrepareProductListing,
    canReadListingTemplates,
    ProductController.previewProductListing,
);
router.post(
    '/emag-translations',
    canPrepareProductListing,
    canReadListingTemplates,
    canUpdateIntegrations,
    ProductController.prepareEmagTranslations,
);
router.post(
    '/',
    canCreateProduct,
    productUpload,
    ProductController.createProduct,
);
router.put(
    '/:id',
    canUpdateProduct,
    productUpload,
    ProductController.updateProduct,
);
router.patch(
    '/:id',
    canUpdateProduct,
    ProductController.updateProductDetails,
);
router.delete(
    '/:id',
    requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.DELETE}`),
    ProductController.deleteProduct,
);

export default router;
