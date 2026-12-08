import { requestEmag } from '../../../providers/emag/emag.request';
import { EmagResponseSchema } from '../../../providers/emag/emag.response';

export class EmagAccountsApiClient {
    static async checkConnection(baseUrl: string, username: string, password: string): Promise<void> {
        await requestEmag(baseUrl, username, password, 'product_offer/count', {}, EmagResponseSchema, { retryRead: true, throttle: false });
    }
}
