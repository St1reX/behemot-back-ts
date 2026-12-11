import { requestAllegro } from '../../../providers/allegro/allegro.request';
import { AllegroImpliedWarrantiesSchema, AllegroReturnPoliciesSchema, AllegroUserSchema } from './allegroAccounts.schema';

export class AllegroAccountsApiClient {
    static getUser(baseUrl: string, accessToken: string) {
        return requestAllegro(baseUrl, accessToken, 'me', AllegroUserSchema);
    }

    static async getPublicationOptions(baseUrl: string, accessToken: string) {
        const [returns, complaints] = await Promise.all([
            requestAllegro(baseUrl, accessToken, 'after-sales-service-conditions/return-policies', AllegroReturnPoliciesSchema),
            requestAllegro(baseUrl, accessToken, 'after-sales-service-conditions/implied-warranties', AllegroImpliedWarrantiesSchema),
        ]);
        return { returnPolicies: returns.returnPolicies, impliedWarranties: complaints.impliedWarranties };
    }
}
