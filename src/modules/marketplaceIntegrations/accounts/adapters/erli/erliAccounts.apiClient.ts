import { requestErli } from '../../../providers/erli/erli.request';
import { ErliShopSchema } from './erliAccounts.schema';

export class ErliAccountsApiClient {
    static getShop(baseUrl: string, token: string) {
        return requestErli(baseUrl, token, 'me', ErliShopSchema);
    }
}
