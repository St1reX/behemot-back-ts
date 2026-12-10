import { Router } from 'express';
import { requireAuth } from '../../../middlewares/auth/requireAuth';
import { requirePrivilege } from '../../../middlewares/auth/requirePrivilege';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { MarketplaceOfferSyncController } from '../offerSync/offerSync.controller';

const router = Router();
const canSynchronize = [
    requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`),
    requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.UPDATE}`),
];

router.post(
    '/:id/listings/synchronize',
    requireAuth,
    ...canSynchronize,
    MarketplaceOfferSyncController.synchronizeListings,
);

export default router;
