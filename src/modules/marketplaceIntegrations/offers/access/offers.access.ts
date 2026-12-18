import { requirePrivilege } from '../../../../middlewares/auth/requirePrivilege';
import { ACTIONS } from '../../../../shared/constants/actions';
import { ENTITIES } from '../../../../shared/constants/entities';

const updateListing = [
    requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`),
    requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.UPDATE}`),
];

export const marketplaceOffersAccess = {
    changeListingPublication: updateListing,
    updateListing,
    getListingDetails: [
        requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.READ}`),
        requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.READ}`),
    ],
    prepareListing: [
        requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.READ}`),
        requirePrivilege([`${ENTITIES.PRODUCT}:${ACTIONS.CREATE}`, `${ENTITIES.PRODUCT}:${ACTIONS.UPDATE}`]),
    ],
};
