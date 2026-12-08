import { requestAllegro } from '../../../providers/allegro/allegro.request';
import { AllegroUserSchema } from './allegroAccounts.schema';

export class AllegroAccountsApiClient {
    static getUser(baseUrl: string, accessToken: string) {
        return requestAllegro(baseUrl, accessToken, 'me', AllegroUserSchema);
    }
}
