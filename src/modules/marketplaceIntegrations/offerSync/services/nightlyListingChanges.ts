import type { Prisma } from '@prisma/client';
import sanitizeHtml from 'sanitize-html';
import type { ProductRepository } from '../../../product/repositories/productRepository';
import { hasListingText, prepareListingHtml, sanitizeListingHtml } from '../../../productListingTemplate/utils/rendering/listingHtml';
import { mapProductListingContent } from '../../../productListingTemplate/mappers/productListingContentMapper';
import type { MarketplaceListingDetails } from '../../offers/types/offers.response.types';
import type { MarketplaceListingsPage } from '../../offers/types/offers.types';
import type { MarketplaceListingSnapshot } from '../../offers/mappers/marketplaceListingSnapshot';
import type { NightlySyncRow } from '../types/nightlySync.types';

type Product = Awaited<ReturnType<typeof ProductRepository.findForNightlyOfferSync>>[number];
type Listing = Product['externalListings'][number];

export interface NightlyListingObservation {
    listing: Listing;
    account: string;
    details: MarketplaceListingDetails;
    remote: MarketplaceListingsPage['listings'][number] | undefined;
    snapshot: MarketplaceListingSnapshot;
    contentLanguage?: string;
}

const fieldLabels = {
    sku: 'SKU / sygnatura',
    title: 'Tytuł',
    description: 'Opis',
    summary: 'Skrót opisu',
    price: 'Cena brutto',
    currency: 'Waluta',
    quantity: 'Stan magazynowy',
    ean: 'EAN',
    category: 'Kategoria oferty',
    images: 'Zdjęcia',
    parameters: 'Parametry kategorii',
} satisfies Record<keyof MarketplaceListingSnapshot, string>;

function listingHtml(sections: MarketplaceListingDetails['description'] | null) {
    const html = sanitizeListingHtml((sections ?? []).flatMap(({ items }) =>
        items.flatMap((item) => item.type === 'TEXT' ? [item.content] : []),
    ).join('\n'), false, ['h1']);
    return hasListingText(html) ? html : null;
}

function comparableText(html: string | null) {
    if (html === null) return null;
    return sanitizeHtml(html.replace(/<\/(?:p|li|h[1-3]|blockquote)>|<br\s*\/?>/gi, '$& '), {
        allowedTags: [], allowedAttributes: {},
    }).replace(/&nbsp;|\s+/gu, ' ').trim().normalize('NFC');
}

function comparableCatalogueHtml(value: string | null) {
    return value === null ? null : prepareListingHtml(value)
        .replace(/<(\/?)(strong|em)>/g, (_, close: string, tag: string) => `<${close}${tag === 'strong' ? 'b' : 'i'}>`)
        .replace(/\s+</g, ' <').replace(/>\s+</g, '><').trim();
}

function productReference(product: Product, listing: Listing) {
    if (listing.channel === 'ALLEGRO' && listing.lastSyncedContentVersion !== null) return `BHM-${listing.id}`;
    return listing.channel === 'EMAG' ? product.sku.replace(/[\s,;]/g, '') : product.sku;
}

export function compareManagedListing(product: Product, observation: NightlyListingObservation): NightlySyncRow[] {
    const { listing, snapshot, details, remote, account } = observation;
    const context = { kind: 'conflict' as const, account, productId: product.id, sku: product.sku, externalId: details.externalId };
    const differences: NightlySyncRow[] = [];
    const compare = (field: string, before: string | null, after: string | null) => {
        if (before !== after) differences.push({ ...context, field, before, after });
    };

    if (details.publicationStatus !== 'UNKNOWN') compare('Status publikacji', listing.publicationStatus, details.publicationStatus);
    if (remote?.externalUrl) compare('Adres oferty', listing.externalUrl, remote.externalUrl);

    const baseline = listing.marketplaceSnapshot;
    const expected = baseline && typeof baseline === 'object' && !Array.isArray(baseline) ? baseline : null;
    const flags = expected?.confirmedFields;
    const confirmedFields = flags && typeof flags === 'object' && !Array.isArray(flags) ? flags : {};
    for (const [field, label] of Object.entries(fieldLabels) as [keyof MarketplaceListingSnapshot, string][]) {
        const before = expected?.[field];
        if ((typeof before === 'string' || before === null) && snapshot[field] !== before) {
            compare(label, before, snapshot[field]);
        }
    }

    // Some marketplace fields have no equivalent in the product. For those fields the stored offer is the reference.
    const expectedReference = productReference(product, listing);
    const comparableFields = [
        ['sku', expectedReference, snapshot.sku],
        ['price', product.price?.toString() ?? null, snapshot.currency === 'PLN' ? snapshot.price : null],
        ['quantity', product.quantity === null ? null : String(product.quantity), snapshot.quantity],
        ['ean', product.ean, snapshot.ean],
    ] as const;
    for (const [field, before, after] of comparableFields) {
        const label = fieldLabels[field];
        if (before !== null && after !== null && confirmedFields[field] !== true && !differences.some((row) => row.field === label)) {
            compare(label, before, after);
        }
    }

    if ((observation.contentLanguage === undefined || observation.contentLanguage === 'pl') && listing.fitments.length <= 1) {
        const fitmentId = listing.fitments[0]?.productFitmentId;
        const fitments = fitmentId ? product.productFitments.filter(({ id }) => id === fitmentId).map((fitment) => ({ ...fitment, isPrimary: true })) : product.productFitments;
        const content = mapProductListingContent({ ...product, productFitments: fitments });
        const contentFields = [
            ['title', content.title, snapshot.title],
            ['description', content.description, listingHtml(details.description)],
            ['summary', content.summary, listingHtml(details.summary)],
        ] as const;
        for (const [field, before, after] of contentFields) {
            const label = fieldLabels[field];
            if (before && after && confirmedFields[field] !== true && !differences.some((row) => row.field === label)) {
                if (field === 'title' ? before.trim().normalize('NFC') !== after.trim().normalize('NFC') : comparableText(before) !== comparableText(after)) {
                    compare(label, before, after);
                }
            }
        }
    }
    return differences;
}

export function collectLegacyChanges(product: Product, observations: NightlyListingObservation[]) {
    const data: Pick<Prisma.ProductUpdateManyMutationInput, 'sku' | 'price' | 'quantity' | 'customName' | 'customDescription' | 'customSummary' | 'ean'> = {};
    const changes: NightlySyncRow[] = [];
    const conflicts: NightlySyncRow[] = [];

    function compare(
        field: string,
        local: string | null,
        valueFrom: (offer: NightlyListingObservation) => string | null,
        apply: (value: string) => void,
        normalize: (value: string | null) => string | null = (value) => value,
    ) {
        const values = new Map<string, { value: string; offer: NightlyListingObservation }>();
        for (const offer of observations) {
            const value = valueFrom(offer);
            if (value !== null) values.set(normalize(value) ?? value, { value, offer });
        }
        const entries = [...values.values()];
        for (const { value, offer } of entries) {
            if (normalize(local) === normalize(value)) continue;
            const row = {
                account: offer.account, externalId: offer.details.externalId, productId: product.id,
                sku: product.sku, field, before: local, after: value,
            };
            if (entries.length > 1) {
                conflicts.push({ ...row, kind: 'conflict', message: 'Powiązane oferty mają różne wartości. Pole wymaga decyzji.' });
            } else {
                apply(value);
                changes.push({ ...row, kind: 'legacy' });
            }
        }
    }

    compare(fieldLabels.sku, product.sku, ({ listing, snapshot }) => {
        if (!snapshot.sku?.trim() || (listing.channel === 'ALLEGRO' && listing.lastSyncedContentVersion !== null)) return null;
        return productReference(product, listing) === snapshot.sku ? product.sku : snapshot.sku.trim();
    }, (value) => { data.sku = value; });
    compare(fieldLabels.price, product.price?.toString() ?? null, ({ snapshot }) =>
        snapshot.currency === 'PLN' && snapshot.price !== null && /^\d{1,4}(?:\.\d{1,2})?$/.test(snapshot.price) ? snapshot.price : null,
    (value) => { data.price = value; });
    compare(fieldLabels.quantity, product.quantity === null ? null : String(product.quantity), ({ snapshot }) =>
        snapshot.quantity !== null && Number(snapshot.quantity) >= 0 && Number(snapshot.quantity) <= 2_147_483_647 ? snapshot.quantity : null,
    (value) => { data.quantity = Number(value); });
    compare(fieldLabels.ean, product.ean, ({ snapshot }) => snapshot.ean && /^\d{8,14}$/.test(snapshot.ean) ? snapshot.ean : null,
        (value) => { data.ean = value; });

    // Localized or fitment-specific descriptions must not replace the shared catalogue content.
    if (!product.listingTemplate && observations.every(({ listing, contentLanguage }) =>
        listing.fitments.length === 0 && (contentLanguage === undefined || contentLanguage === 'pl'),
    )) {
        compare(fieldLabels.title, product.customName, ({ snapshot }) => snapshot.title && snapshot.title.length <= 255 ? snapshot.title : null,
            (value) => { data.customName = value; }, (value) => value?.trim().normalize('NFC') ?? null);
        compare(fieldLabels.description, product.customDescription, ({ details }) => listingHtml(details.description),
            (value) => { data.customDescription = value; }, comparableCatalogueHtml);
        compare(fieldLabels.summary, product.customSummary, ({ details }) => listingHtml(details.summary),
            (value) => { data.customSummary = value; }, comparableCatalogueHtml);
    }
    return { data, changes, conflicts };
}
