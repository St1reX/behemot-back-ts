import { Prisma } from '@prisma/client';
import type { PrestashopLocalizedText, PrestashopOfferForEdit } from './prestashopOffers.schema';

const polishVatMultiplier = '1.23';

export function getPrestashopGrossPrice(netPrice: string): string {
    return new Prisma.Decimal(netPrice).mul(polishVatMultiplier).toFixed(2, Prisma.Decimal.ROUND_HALF_UP);
}

export function getPrestashopNetPrice(grossPrice: string): string {
    return new Prisma.Decimal(grossPrice).div(polishVatMultiplier).toFixed(6, Prisma.Decimal.ROUND_HALF_UP);
}

export function getListingLanguage(name: PrestashopLocalizedText) {
    return Array.isArray(name) ? (name.find((translation) => translation.value.trim()) ?? name[0])?.id : undefined;
}

export function getPrestashopTranslation(value: PrestashopLocalizedText | null | undefined, languageId?: string): string {
    if (typeof value === 'string') return value;
    return value?.find((translation) => translation.id === languageId)?.value ?? '';
}

export function getPrestashopBaseStockId(product: Pick<PrestashopOfferForEdit, 'associations'>) {
    return product.associations?.stock_availables?.find((stock) => stock.id_product_attribute === '0')?.id;
}
