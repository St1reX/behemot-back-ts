import sanitizeHtml from 'sanitize-html';
import type { ProductRepository } from '../../../product/repositories/productRepository';
import { hasListingText, sanitizeListingHtml } from '../../../productListingTemplate/utils/rendering/listingHtml';
import { expectedListingState } from './managedListingState';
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
    const saved = baseline && typeof baseline === 'object' && !Array.isArray(baseline) ? baseline : {};
    const flags = saved.confirmedFields;
    const confirmedFields = flags && typeof flags === 'object' && !Array.isArray(flags) ? flags : {};
    const managed = !product.isLegacy && product.isManagedByBehemot;
    const state = expectedListingState(product, listing);
    const local: Partial<MarketplaceListingSnapshot> = {
        sku: !managed && listing.channel === 'ALLEGRO' && listing.lastSyncedContentVersion === null ? state.sku : state.reference,
        price: snapshot.currency === 'PLN' || observation.verifyDraft ? state.grossPrice : null,
        quantity: state.quantity === null ? null : String(state.quantity),
        ean: state.ean,
    };
    if ((observation.contentLanguage === undefined || observation.contentLanguage === 'pl') && listing.fitments.length <= 1) {
        local.title = state.title;
        local.description = state.description;
        local.summary = state.summary;
    }

    for (const [field, label] of Object.entries(fieldLabels) as [keyof MarketplaceListingSnapshot, string][]) {
        const previous = saved[field];
        const actual = snapshot[field];
        const expected = local[field];
        const stored = typeof previous === 'string' || previous === null;
        // Imported offers retain per-account overrides. Managed offers follow the current product.
        if (!managed && stored && previous !== actual) {
            compare(label, previous, actual);
            continue;
        }
        const required = observation.verifyDraft && (field === 'price' || field === 'sku' || field === 'quantity');
        const text = field === 'description' || field === 'summary';
        const observed = text ? listingHtml(details[field]) : actual;
        if (!expected || (!managed && confirmedFields[field] === true) || (observed === null && !required)) {
            if (stored) compare(label, previous, actual);
            continue;
        }
        if (field === 'price' && snapshot.currency !== 'PLN') {
            compare(label, expected, null);
        } else if (text) {
            if (comparableText(expected) !== comparableText(observed)) compare(label, expected, observed);
        } else if (field === 'title') {
            if (expected.trim().normalize('NFC') !== observed?.trim().normalize('NFC')) compare(label, expected, observed);
        } else {
            compare(label, expected, observed);
        }
    }
    return differences;
}
