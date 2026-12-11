import { requestPrestashop } from '../../../providers/prestashop/prestashop.request';
import { PrestashopShopsSchema, PrestashopTaxRuleGroupsSchema } from './prestashopAccounts.schema';

export class PrestashopAccountsApiClient {
    static async getFirstShop(baseUrl: string, apiKey: string) {
        const { shops } = await requestPrestashop(baseUrl, apiKey, 'shops', PrestashopShopsSchema, {
            query: { display: 'full', limit: '1' },
        });
        return shops[0];
    }

    static async getTaxRuleGroups(baseUrl: string, apiKey: string, shopId: string) {
        const { tax_rule_groups } = await requestPrestashop(baseUrl, apiKey, 'tax_rule_groups', PrestashopTaxRuleGroupsSchema, {
            shopId,
            query: { display: '[id,name]', 'filter[active]': '1', 'filter[deleted]': '0', sort: '[name_ASC,id_ASC]' },
        });
        return tax_rule_groups;
    }
}
