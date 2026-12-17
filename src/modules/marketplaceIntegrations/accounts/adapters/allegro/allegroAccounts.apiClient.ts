import type { z } from 'zod';
import { requestAllegro } from '../../../providers/allegro/allegro.request';
import { AllegroImpliedWarrantiesSchema, AllegroResponsibleProducersSchema, AllegroReturnPoliciesSchema, AllegroUserSchema } from './allegroAccounts.schema';

export class AllegroAccountsApiClient {
    static getUser(baseUrl: string, accessToken: string) {
        return requestAllegro(baseUrl, accessToken, 'me', AllegroUserSchema);
    }

    static async getPublicationOptions(baseUrl: string, accessToken: string) {
        const [returns, complaints, responsibleProducers] = await Promise.all([
            requestAllegro(baseUrl, accessToken, 'after-sales-service-conditions/return-policies', AllegroReturnPoliciesSchema),
            requestAllegro(baseUrl, accessToken, 'after-sales-service-conditions/implied-warranties', AllegroImpliedWarrantiesSchema),
            AllegroAccountsApiClient.getResponsibleProducers(baseUrl, accessToken),
        ]);
        return { returnPolicies: returns.returnPolicies, impliedWarranties: complaints.impliedWarranties, responsibleProducers };
    }

    private static async getResponsibleProducers(baseUrl: string, accessToken: string) {
        const producers: z.infer<typeof AllegroResponsibleProducersSchema>['responsibleProducers'] = [];
        const limit = 1000;
        for (let offset = 0; offset <= 50000; offset += limit) {
            const { responsibleProducers } = await requestAllegro(baseUrl, accessToken, 'sale/responsible-producers',
                AllegroResponsibleProducersSchema, { query: { limit: String(limit), offset: String(offset) } });
            producers.push(...responsibleProducers);
            if (responsibleProducers.length < limit) break;
        }
        return producers;
    }
}
