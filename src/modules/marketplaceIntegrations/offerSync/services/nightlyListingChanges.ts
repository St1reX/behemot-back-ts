import sanitizeHtml from 'sanitize-html';
import type { ProductRepository } from '../../../product/repositories/productRepository';
import { hasListingText, sanitizeListingHtml } from '../../../productListingTemplate/utils/rendering/listingHtml';
import { mapProductListingContent } from '../../../productListingTemplate/mappers/productListingContentMapper';
import type { MarketplaceListingDetails } from '../../offers/types/offers.response.types';
import type { MarketplaceListingsPage } from '../../offers/types/offers.types';
import type { MarketplaceListingSnapshot } from '../../offers/mappers/marketplaceListingSnapshot';
import type { NightlySyncRow } from '../types/nightlySync.types';

type Product = NonNullable<Awaited<ReturnType<typeof ProductRepository.findById>>>;
type Listing = Product['externalListings'][number];

export interface NightlyListingObservation {
    listing: Listing;
    account: string;
    details: MarketplaceListingDetails;
    remote: MarketplaceListingsPage['listings'][number] | undefined;
    snapshot: MarketplaceListingSnapshot;
    contentLanguage?: string;
    verifyDraft?: boolean;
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

function productReference(product: Product, listing: Listing, verifyDraft?: boolean) {
    if (listing.channel === 'ALLEGRO' && (verifyDraft || listing.lastSyncedContentVersion !== null)) return `BHM-${listing.id}`;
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
    const expectedReference = productReference(product, listing, observation.verifyDraft);
    const comparableFields = [
        ['sku', expectedReference, snapshot.sku],
        ['price', product.price?.toString() ?? null, snapshot.currency === 'PLN' ? snapshot.price : null],
        ['quantity', product.quantity === null ? null : String(product.quantity), snapshot.quantity],
        ['ean', product.ean, snapshot.ean],
    ] as const;
    for (const [field, before, after] of comparableFields) {
        const label = fieldLabels[field];
        const required = observation.verifyDraft && field !== 'ean';
        if (before !== null && (after !== null || required) && confirmedFields[field] !== true && !differences.some((row) => row.field === label)) {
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
