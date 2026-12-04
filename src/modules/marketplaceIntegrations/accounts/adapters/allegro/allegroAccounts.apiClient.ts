import { throwAllegroError } from '../../../providers/allegro/allegro.errors';
import { parseAllegroResponse } from '../../../providers/allegro/allegro.response';
import { AllegroUserSchema } from './allegroAccounts.schema';

export class AllegroAccountsApiClient {
    static async getUser(baseUrl: string, accessToken: string) {
        try {
            const response = await fetch(new URL('me', baseUrl), {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/vnd.allegro.public.v1+json',
                    'User-Agent': 'Behemot/1.0',
                },
                signal: AbortSignal.timeout(10_000),
                redirect: 'error',
            });
            return await parseAllegroResponse(response, AllegroUserSchema);
        } catch (error) {
            throwAllegroError(error);
        }
    }
}
