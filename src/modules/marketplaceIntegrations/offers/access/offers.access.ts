import { requirePrivilege } from '../../../../middlewares/auth/requirePrivilege';
import { ACTIONS } from '../../../../shared/constants/actions';
import { ENTITIES } from '../../../../shared/constants/entities';

export const marketplaceOffersAccess = {
    changeListingPublication: [
        requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`),
        requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.UPDATE}`),
    ],
    getListingDetails: [
        requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.READ}`),
        requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.READ}`),
    ],
    synchronizeListings: [
        requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`),
        requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.UPDATE}`),
    ],
};
