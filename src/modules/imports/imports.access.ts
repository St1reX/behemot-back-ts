import { requirePrivilege } from '../../middlewares/auth/requirePrivilege';
import { ACTIONS } from '../../shared/constants/actions';
import { ENTITIES } from '../../shared/constants/entities';

export const importsAccess = {
    // Kolejne middleware wymagają wszystkich wymienionych uprawnień.
    importBolmaProducts: [
        requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`),
        requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.CREATE}`),
        requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.UPDATE}`),
        requirePrivilege(`${ENTITIES.CAR_BRAND}:${ACTIONS.CREATE}`),
        requirePrivilege(`${ENTITIES.CAR_MODEL}:${ACTIONS.CREATE}`),
        requirePrivilege(`${ENTITIES.CAR_GENERATION}:${ACTIONS.CREATE}`),
    ],
    importOptimaProducts: [
        requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`),
        requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.UPDATE}`),
    ],
};
