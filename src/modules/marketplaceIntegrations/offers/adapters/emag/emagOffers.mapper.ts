import { sanitizeListingHtml } from '../../../../productListingTemplate/utils/rendering/listingHtml';
import type { MarketplaceListingDetails, MarketplaceListingPreview } from '../../types/offers.response.types';
import type { EmagOfferCategory, EmagOfferDetails } from './emagOffers.schema';
import { Prisma, type ListingPublicationStatus } from '@prisma/client';

export function mapEmagPublicationStatus(status: EmagOfferDetails['status']): ListingPublicationStatus {
    return status === 1 ? 'ACTIVE' : status === 2 ? 'ENDED' : 'INACTIVE';
}

export function mapEmagGrossPrice(salePrice: string, vatRate: string) {
    return new Prisma.Decimal(salePrice).mul(new Prisma.Decimal(vatRate).plus(1)).toFixed(2, Prisma.Decimal.ROUND_HALF_UP);
}

export function mapEmagOfferPreview(offer: EmagOfferDetails, price: MarketplaceListingPreview['price']): MarketplaceListingPreview {
    const stock = offer.estimated_stock ?? offer.general_stock ?? null;
    const imagePriority = (displayType?: number) => displayType === 1 ? 0 : displayType === 2 ? 1 : 2;
    const images = [...(offer.images ?? [])].sort((left, right) => imagePriority(left.display_type) - imagePriority(right.display_type));
    return {
        title: offer.name ?? '',
        externalReference: offer.part_number ?? null,
        publicationStatus: mapEmagPublicationStatus(offer.status),
        price,
        stock: stock === null ? null : { available: stock, unit: 'UNIT' },
        images: [...new Set(images.map((image) => image.url))],
    };
}

export function mapEmagOfferDetails(offer: EmagOfferDetails, category: EmagOfferCategory | null, vatRate: string | null, messages: MarketplaceListingDetails['messages']): MarketplaceListingDetails {
    const preview = mapEmagOfferPreview(offer, offer.sale_price == null || vatRate === null ? null : {
        amount: mapEmagGrossPrice(offer.sale_price, vatRate),
        currency: offer.currency ?? null,
        label: 'Cena brutto',
    });
    const characteristicNames = new Map((category?.characteristics ?? []).map((characteristic) => [characteristic.id, characteristic.name]));
    const parameters = new Map<string, { name: string; values: string[] }>();
    for (const characteristic of offer.characteristics ?? []) {
        const parameter = parameters.get(characteristic.id) ?? { name: characteristicNames.get(characteristic.id) ?? `Parametr #${characteristic.id}`, values: [] };
        const value = characteristic.tag ? `${characteristic.value} (${characteristic.tag})` : characteristic.value;
        if (!parameter.values.includes(value)) parameter.values.push(value);
        parameters.set(characteristic.id, parameter);
    }
    const formatValidationStatuses = (statuses: EmagOfferDetails['validation_status']) => statuses
        .map((status) => status.description ?? String(status.value)).join('\n');
    const fields = [
        { label: 'Zakres treści', value: 'Własne dane sprzedawcy; mogą różnić się od publicznego katalogu eMAG.' },
        { label: 'Marka', value: offer.brand ?? '' },
        { label: 'EAN', value: offer.ean?.join(', ') ?? '' },
        { label: 'Klucz produktu eMAG', value: offer.part_number_key ?? '' },
        { label: 'ID stawki VAT', value: offer.vat_id ?? '' },
        { label: 'Stawka VAT', value: vatRate === null ? '' : `${new Prisma.Decimal(vatRate).mul(100).toString()}%` },
        { label: 'Gwarancja', value: offer.warranty === null || offer.warranty === undefined ? '' : `${offer.warranty} mies.` },
        { label: 'Możliwość aktualizacji treści', value: offer.ownership === true ? 'Tak' : offer.ownership === false ? 'Nie — treścią zarządza katalog eMAG' : '' },
        { label: 'Łączny stan magazynowy', value: offer.general_stock === null || offer.general_stock === undefined ? '' : `${offer.general_stock} szt.` },
        { label: 'Walidacja dokumentacji', value: formatValidationStatuses(offer.validation_status) },
        { label: 'Walidacja oferty', value: formatValidationStatuses(offer.offer_validation_status) },
        { label: 'Walidacja tłumaczenia', value: formatValidationStatuses(offer.translation_validation_status) },
    ].filter((field) => field.value !== '');
    const missingContent = [!offer.description?.trim() ? 'opisu' : null, preview.images.length === 0 ? 'zdjęć' : null]
        .filter((field): field is string => field !== null);

    return {
        ...preview,
        externalId: offer.id,
        category: offer.category_id ? { id: offer.category_id, name: category?.name ?? null } : null,
        summary: null,
        description: offer.description?.trim() ? [{ items: [{ type: 'TEXT', content: sanitizeListingHtml(offer.description, true, ['h1']) }] }] : [],
        parameterGroups: parameters.size > 0 ? [{ title: 'Parametry produktu', parameters: [...parameters.values()] }] : [],
        informationGroups: [{ title: 'Dane eMAG', fields }],
        messages: [
            ...messages,
            ...(missingContent.length > 0 ? [{
                type: 'warning' as const,
                message: `eMAG nie udostępnił ${missingContent.join(' ani ')} przez API dla tej oferty. Dane mogą być widoczne na publicznej stronie eMAG, ale nie są dostępne w podglądzie Behemota.`,
            }] : []),
            ...(offer.offer_validation_status.some((status) => status.value === 2) ? [{ type: 'warning' as const, message: 'eMAG oznaczył cenę oferty jako nieprawidłową.' }] : []),
            ...(offer.validation_status.some((status) => [5, 6, 8, 10].includes(status.value)) ? [{ type: 'warning' as const, message: 'Status dokumentacji eMAG blokuje sprzedaż produktu.' }] : []),
            ...(offer.validation_status.some(({ value }) => value === 11) ? [{ type: 'warning' as const, message: 'Zmiany dokumentacji oczekują na weryfikację eMAG.' }] : []),
            ...(offer.validation_status.some(({ value }) => value === 12) ? [{ type: 'warning' as const, message: 'eMAG odrzucił ostatnią aktualizację dokumentacji. Sprawdź powód w panelu sprzedawcy.' }] : []),
        ],
    };
}
