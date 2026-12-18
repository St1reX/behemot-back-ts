import { Prisma } from '@prisma/client';
import type { MarketplaceListingDetails } from '../types/offers.response.types';

export type MarketplaceListingSnapshot = ReturnType<typeof marketplaceListingSnapshot>;

export function marketplaceListingSnapshot(details: MarketplaceListingDetails) {
    const groups = details.parameterGroups.flatMap(({ title, parameters }) =>
        parameters.map(({ name, values }) => JSON.stringify([title, name, [...values].sort()])),
    ).sort();
    const ean = details.informationGroups.flatMap(({ fields }) => fields).find(({ label }) => label === 'EAN')?.value
        ?? details.parameterGroups.flatMap(({ parameters }) => parameters).find(({ name }) => /^(ean|gtin)(\s|$)/i.test(name))?.values.join(', ')
        ?? null;

    return {
        sku: details.externalReference,
        title: details.title || null,
        description: details.description.length ? JSON.stringify(details.description) : null,
        summary: details.summary?.length ? JSON.stringify(details.summary) : null,
        price: details.price ? new Prisma.Decimal(details.price.amount).toString() : null,
        currency: details.price?.currency ?? null,
        quantity: details.stock?.unit === 'UNIT' ? String(details.stock.available) : null,
        ean,
        category: details.category?.id ?? null,
        images: details.images.length ? JSON.stringify(details.images) : null,
        parameters: JSON.stringify(groups),
    };
}
