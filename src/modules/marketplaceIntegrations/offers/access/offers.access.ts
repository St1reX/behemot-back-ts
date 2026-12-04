import { requirePrivilege } from '../../../../middlewares/auth/requirePrivilege';
import { ACTIONS } from '../../../../shared/constants/actions';
import { ENTITIES } from '../../../../shared/constants/entities';

export const marketplaceOffersAccess = {
    synchronizeListings: [
        requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`),
        requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.UPDATE}`),
    ],
};
