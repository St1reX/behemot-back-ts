import { Router } from 'express';
import { requireAuth } from '../../../middlewares/auth/requireAuth';
import { requirePrivilege } from '../../../middlewares/auth/requirePrivilege';
import { ACTIONS } from '../../../shared/constants/actions';
import { ENTITIES } from '../../../shared/constants/entities';
import { AllegroOAuthController } from '../accounts/adapters/allegro/oAuth/allegroOAuth.controller';

const router = Router();

router.get(
    '/allegro/configuration',
    requireAuth,
    requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`),
    AllegroOAuthController.configuration,
);
router.post(
    '/allegro/authorize',
    requireAuth,
    requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`),
    AllegroOAuthController.authorize,
);
router.get(
    '/allegro/callback',
    requireAuth,
    requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`),
    AllegroOAuthController.callback,
);

export default router;
