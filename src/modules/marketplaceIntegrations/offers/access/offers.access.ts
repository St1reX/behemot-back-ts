import type { RequestHandler } from 'express';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { ROLES } from '../../../../shared/constants/roles';
import { requirePrivilege } from '../../../../middlewares/auth/requirePrivilege';
import { ACTIONS } from '../../../../shared/constants/actions';
import { ENTITIES } from '../../../../shared/constants/entities';

const updateListing = [
    requirePrivilege(`${ENTITIES.INTEGRATION}:${ACTIONS.UPDATE}`),
    requirePrivilege(`${ENTITIES.PRODUCT}:${ACTIONS.UPDATE}`),
];

const requireSuperadmin: RequestHandler = (req, _res, next) => {
    if (!req.user?.isActive || req.user.role.name !== ROLES.SUPERADMIN) {
        return next(new AppError(ErrorNames.FORBIDDEN, 403, 'Ta operacja wymaga roli superadmina.'));
    }
    next();
};

export const marketplaceOffersAccess = {
    endEmagOffer: requireSuperadmin,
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
