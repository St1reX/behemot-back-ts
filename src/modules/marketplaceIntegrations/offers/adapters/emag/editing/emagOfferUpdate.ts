import { Prisma } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../../../errors/errorHandler';
import type { MarketplaceListingUpdate } from '../../../types/offers.request.types';
import { mapEmagGrossPrice } from '../emagOffers.mapper';
import { emagMaxStock, type EmagOfferDetails, type EmagOfferPatch } from '../emagOffers.schema';

const marketCurrencies = { RO: 'RON', BG: 'EUR', HU: 'HUF' };
export type EmagMarket = keyof typeof marketCurrencies;

export function getEmagCurrencyType(currency: EmagOfferDetails['currency'], market: EmagMarket): EmagOfferPatch['currency_type'] | null {
    if (currency === marketCurrencies[market]) return undefined;
    return currency === 'PLN' || currency === 'EUR' ? currency : null;
}

function getEditablePrice(offer: EmagOfferDetails, vatRate: string | null, market: EmagMarket) {
    const { currency, sale_price: salePrice } = offer;
    return salePrice != null && vatRate !== null && currency
        && getEmagCurrencyType(currency, market) !== null
        ? { amount: mapEmagGrossPrice(salePrice, vatRate), currency }
        : null;
}

export function getEmagOfferEditOptions(offer: EmagOfferDetails, vatRate: string | null, market: EmagMarket) {
    const warnings: string[] = [];
    const price = getEditablePrice(offer, vatRate, market);
    const quantity = offer.stock?.length === 1 ? offer.stock[0].value : null;
    if (!price) warnings.push('Edycja ceny wymaga aktualnej ceny, obsługiwanej waluty i stawki VAT oferty.');
    if (quantity === null) warnings.push('Edycja stanu jest dostępna, gdy eMAG zwraca stan jednego magazynu sprzedawcy.');
    return { price, quantity, warnings };
}

export function buildEmagOfferPatch(offer: EmagOfferDetails, input: MarketplaceListingUpdate, vatRate: string | null, market: EmagMarket): EmagOfferPatch {
    const { grossPrice, quantity, emag, ...unsupported } = input;
    if (Object.values(unsupported).some((value) => value !== undefined)) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Przekazano pola edycji niedostępne dla ofert eMAG.');
    }

    const patch: EmagOfferPatch = {};
    if (grossPrice !== undefined) {
        const price = getEditablePrice(offer, vatRate, market);
        if (!price || vatRate === null) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Nie można ustalić ceny, waluty lub stawki VAT oferty eMAG.');
        }
        const amount = new Prisma.Decimal(grossPrice);
        if (!amount.gt(0)) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Podaj dodatnią cenę brutto oferty eMAG.');
        }
        if (!amount.eq(price.amount)) {
            patch.sale_price = amount.div(new Prisma.Decimal(vatRate).plus(1)).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP).toNumber();
            const currencyType = getEmagCurrencyType(price.currency, market);
            if (currencyType) patch.currency_type = currencyType;
        }
    }
    if (quantity !== undefined) {
        if (quantity < 0 || quantity > emagMaxStock) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, `Podaj stan magazynowy eMAG od 0 do ${emagMaxStock}.`);
        }
        if (offer.stock?.length !== 1) {
            throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'eMAG nie zwrócił stanu pojedynczego magazynu dla tej oferty.');
        }
        const [{ warehouse_id, value }] = offer.stock;
        if (quantity !== value) patch.stock = [{ warehouse_id, value: quantity }];
    }
    if (!emag && Object.keys(patch).length === 0) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Przekazane wartości są już zapisane w ofercie eMAG.');
    }
    return patch;
}

export function confirmsEmagOfferPatch(current: EmagOfferDetails, previous: EmagOfferDetails, patch: EmagOfferPatch) {
    if (patch.sale_price !== undefined
        && (current.sale_price == null || !new Prisma.Decimal(current.sale_price).eq(patch.sale_price)
            || current.currency !== previous.currency || current.vat_id !== previous.vat_id)) return false;
    return patch.stock?.every(({ warehouse_id, value }) =>
        current.stock?.some((entry) => entry.warehouse_id === warehouse_id && entry.value === value),
    ) ?? true;
}
