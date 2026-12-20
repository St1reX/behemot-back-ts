import { AppError } from '../../../../../../errors/errorHandler';
import type { EmagConnectionSchema } from '../../../../providers/emag/emagConnection.schema';
import type { EmagListingEditOptions } from '../../../types/offers.response.types';
import { EmagOffersApiClient } from '../emagOffers.apiClient';
import type { EmagOfferDetails } from '../emagOffers.schema';
import { emagMarketLanguages, translateEmagContent } from '../emagOfferTranslations';
import { getEmagDocumentationOfferData, getEmagDocumentationOptions } from './emagOfferDocumentation';
import { getEmagOfferEditOptions } from './emagOfferUpdate';

export function hasApprovedEmagDocumentation(offer: EmagOfferDetails) {
    return offer.validation_status.length > 0 && offer.validation_status.every(({ value }) => value === 9);
}

export async function loadEmagEditorOptions(
    { baseUrl, username, password, market }: ReturnType<typeof EmagConnectionSchema.parse>,
    offer: EmagOfferDetails,
    managed = false,
): Promise<EmagListingEditOptions> {
    let vatRate = null;
    let vatWarning: string | undefined;
    if (offer.sale_price != null && offer.vat_id != null) {
        try {
            vatRate = await EmagOffersApiClient.getVatRate(baseUrl, username, password, offer.vat_id, AbortSignal.timeout(5_000));
        } catch (error) {
            if (!(error instanceof AppError)) throw error;
            vatWarning = error.message;
        }
    }

    const options = getEmagOfferEditOptions(offer, vatRate, market);
    if (vatWarning !== undefined) options.warnings.push(vatWarning);
    const missingContent = [!offer.description?.trim() ? 'opisu' : null, !offer.images?.length ? 'zdjęć' : null].filter(Boolean);
    const hasCrossBorderWarning = market !== 'RO' && missingContent.length > 0;
    if (hasCrossBorderWarning) {
        options.warnings.push(
            `API eMAG nie udostępnia ${missingContent.join(' ani ')} tej oferty na rynku ${market}. `
            + 'Jeśli oferta została automatycznie przeniesiona z Rumunii, sprawdź i edytuj jej treść w ofercie źródłowej na rynku RO.',
        );
    }

    if (managed && !hasApprovedEmagDocumentation(offer)) {
        options.warnings.push('Parametry można zmieniać dopiero po zatwierdzeniu dokumentacji przez eMAG.');
        return { ...options, documentation: null };
    }
    const access = getEmagDocumentationOfferData(offer, market);
    if (!access.data) {
        options.warnings.push(access.error);
        return { ...options, documentation: null };
    }

    if (!offer.handling_time?.length) {
        options.warnings.push('Nie udało się odczytać czasu realizacji z eMAG. Przy zapisie treści magazyn nr 1 otrzyma czas realizacji 0 dni (wysyłka tego samego dnia).');
    }
    const documentation = getEmagDocumentationOptions(offer);
    if (managed) return { ...options, documentation };
    if (!documentation.images && !hasCrossBorderWarning) options.warnings.push('eMAG nie udostępnił aktualnej galerii do edycji.');
    if (!documentation.canLoadParameters) {
        options.warnings.push('eMAG nie udostępnił definicji kategorii lub aktualnych wartości potrzebnych do edycji parametrów.');
    }
    try {
        const source = (offer.source_language ?? emagMarketLanguages[market]).slice(0, 2);
        const { title, description } = await translateEmagContent(documentation, source, 'pl', AbortSignal.timeout(30_000));
        return { ...options, documentation: {
            ...documentation, title: title ?? documentation.title, description: description ?? documentation.description, contentInPolish: true,
        } };
    } catch (error) {
        if (!(error instanceof AppError)) throw error;
        options.warnings.push('Nie udało się przetłumaczyć tytułu i opisu. Edytor pokazuje treść w języku oferty.');
        return { ...options, documentation };
    }
}
