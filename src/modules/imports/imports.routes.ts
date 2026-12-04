import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth/requireAuth';
import { requirePrivilege } from '../../middlewares/auth/requirePrivilege';
import { ACTIONS } from '../../shared/constants/actions';
import { ENTITIES } from '../../shared/constants/entities';
import { importsAccess } from './imports.access';
import { ImportsController } from './imports.controller';

const router = Router();

router.use(requireAuth);
router.get('/bolma/status', ImportsController.getBolmaStatus);
router.get('/optima/status', ImportsController.getOptimaStatus);
router.use(requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.READ}`));
router.get('/bolma/configuration', ImportsController.getBolmaConfiguration);
router.post('/bolma/products', ...importsAccess.importBolmaProducts, ImportsController.importBolmaProducts);
router.get('/bolma/products/report/latest', ImportsController.downloadBolmaReport);
router.get('/bolma/products/report/:importId', ImportsController.downloadBolmaReport);
router.get('/optima/configuration', ImportsController.getOptimaConfiguration);
router.post('/optima/products', ...importsAccess.importOptimaProducts, ImportsController.importOptimaProducts);
router.get('/optima/products/report/latest', ImportsController.downloadOptimaReport);
router.get('/optima/products/report/:importId', ImportsController.downloadOptimaReport);

export default router;
