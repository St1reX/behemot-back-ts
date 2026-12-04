import { requirePrivilege } from '../../middlewares/auth/requirePrivilege';
import { ACTIONS } from '../../shared/constants/actions';
import { ENTITIES } from '../../shared/constants/entities';

export const productListingTemplateAccess = {
    useEditor: requirePrivilege([
        `${ENTITIES.PRODUCT_LISTING_TEMPLATE}:${ACTIONS.READ}`,
        `${ENTITIES.PRODUCT_LISTING_TEMPLATE}:${ACTIONS.CREATE}`,
        `${ENTITIES.PRODUCT_LISTING_TEMPLATE}:${ACTIONS.UPDATE}`,
    ]),
};
