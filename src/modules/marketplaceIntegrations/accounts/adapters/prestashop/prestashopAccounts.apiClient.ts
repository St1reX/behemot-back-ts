import { requestPrestashop } from '../../../providers/prestashop/prestashop.request';
import { PrestashopShopsSchema } from './prestashopAccounts.schema';

export class PrestashopAccountsApiClient {
    static async getFirstShop(baseUrl: string, apiKey: string) {
        const { shops } = await requestPrestashop(baseUrl, apiKey, 'shops', PrestashopShopsSchema, {
            query: { display: 'full', limit: '1' },
        });
        return shops[0];
    }
}
