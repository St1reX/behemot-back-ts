import { requirePrivilege } from '../../middlewares/auth/requirePrivilege';
import { ACTIONS } from '../../shared/constants/actions';
import { ENTITIES } from '../../shared/constants/entities';

export const userAccess = {
    getFormOptions: requirePrivilege([
        `${ENTITIES.USER}:${ACTIONS.CREATE}`,
        `${ENTITIES.USER}:${ACTIONS.UPDATE}`,
    ]),
};
