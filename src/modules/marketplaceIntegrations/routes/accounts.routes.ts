import { Router } from 'express';
import { requireAuth } from '../../../middlewares/auth/requireAuth';
import { requirePrivilege } from '../../../middlewares/auth/requirePrivilege';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { MarketplaceAccountsController } from '../accounts/accounts.controller';

const router = Router();
const canReadIntegrations = requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.READ}`);
const canUpdateIntegrations = requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`);

router.get(
    '/',
    requireAuth,
    canReadIntegrations,
    MarketplaceAccountsController.getIntegrations,
);
router.get('/:id/publication-defaults', requireAuth, canReadIntegrations, MarketplaceAccountsController.getPublicationDefaults);
router.patch('/:id/publication-defaults', requireAuth, canReadIntegrations, canUpdateIntegrations, MarketplaceAccountsController.updatePublicationDefaults);
router.get('/:id/allegro/publication-options', requireAuth, canReadIntegrations, MarketplaceAccountsController.getAllegroPublicationOptions);
router.get('/:id/emag/vat-rates', requireAuth, canReadIntegrations, MarketplaceAccountsController.getEmagVatRates);
router.get('/:id/prestashop/tax-rule-groups', requireAuth, canReadIntegrations, MarketplaceAccountsController.getPrestashopTaxRuleGroups);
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
    canUpdateIntegrations,
    MarketplaceAccountsController.checkMarketplaceConnection,
);

export default router;
