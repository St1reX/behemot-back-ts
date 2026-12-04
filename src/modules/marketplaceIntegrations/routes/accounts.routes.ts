import { Router } from 'express';
import { requireAuth } from '../../../middlewares/auth/requireAuth';
import { requirePrivilege } from '../../../middlewares/auth/requirePrivilege';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { MarketplaceAccountsController } from '../accounts/accounts.controller';

const router = Router();

router.get(
    '/',
    requireAuth,
    requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.READ}`),
    MarketplaceAccountsController.getIntegrations,
);
router.post(
    '/:channel',
    requireAuth,
    requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.CREATE}`),
    MarketplaceAccountsController.createMarketplaceIntegration,
);
router.delete(
    '/:id',
    requireAuth,
    requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.DELETE}`),
    MarketplaceAccountsController.deleteMarketplaceIntegration,
);
router.post(
    '/:id/check-status',
    requireAuth,
    requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`),
    MarketplaceAccountsController.checkMarketplaceConnection,
);

export default router;
