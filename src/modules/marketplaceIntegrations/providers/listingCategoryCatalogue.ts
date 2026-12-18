import { AppError, ErrorNames } from '../../../errors/errorHandler';
import type { IntegrationEnvironment, MarketplaceIntegrationChannel } from '@prisma/client';
import type { MarketplaceCategorySyncProgress } from '../offerSync/types/offerSync.response.types';
import type { MarketplaceListingCategoriesQuery } from '../offers/types/offers.types';
import type { MarketplaceListingCategoriesPage, MarketplaceListingCategory } from '../offers/types/offers.response.types';

export function getListingCategoryCatalogueScope(integration: {
    id: string;
    channel: MarketplaceIntegrationChannel;
    environment: IntegrationEnvironment;
    baseUrl: string | null;
}) {
    return integration.channel === 'EMAG' || integration.channel === 'PRESTASHOP' ? integration.id : `${integration.environment}:${integration.baseUrl ?? ''}`;
}

export async function loadListingCategoryCatalogue(
    loadPage: (query: MarketplaceListingCategoriesQuery) => Promise<MarketplaceListingCategoriesPage>,
    loadBranches: ((parentIds: (string | undefined)[]) => Promise<MarketplaceListingCategoriesPage[]>) | undefined,
    onProgress: (progress: MarketplaceCategorySyncProgress) => void,
) {
    const categories = new Map<string, MarketplaceListingCategory>();
    let pagesFetched = 0;
    if (loadBranches) {
        const pending: (string | undefined)[] = [undefined];
        while (pending.length) {
            const batch = pending.splice(0, 6);
            const pages = await loadBranches(batch);
            pagesFetched += pages.length;
            for (const [index, page] of pages.entries()) {
                const parentId = batch[index];
                for (const category of page.categories) {
                    if (categories.has(category.id)) continue;
                    categories.set(category.id, { ...category, parentId: parentId ?? null });
                    if (!category.leaf) pending.push(category.id);
                }
            }
            onProgress({ processed: categories.size, pages: pagesFetched, remainingBranches: pending.length });
        }
    } else {
        let cursor: number | undefined;
        do {
            const page = await loadPage({ cursor, includeBranches: true });
            pagesFetched++;
            const previousSize = categories.size;
            for (const category of page.categories) categories.set(category.id, category);
            if (page.nextCursor !== null && ((cursor !== undefined && page.nextCursor <= cursor) || previousSize === categories.size)) {
                throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Integracja zwróciła nieprawidłową paginację kategorii.');
            }
            cursor = page.nextCursor ?? undefined;
            onProgress({ processed: categories.size, pages: pagesFetched });
        } while (cursor !== undefined);
    }

    return [...categories.values()].map((category) => {
        let path = category.path;
        if (!path) {
            const names = [category.name];
            const visited = new Set([category.id]);
            let parentId = category.parentId;
            while (parentId && !visited.has(parentId)) {
                const parent = categories.get(parentId);
                if (!parent) break;
                names.unshift(parent.name);
                visited.add(parentId);
                parentId = parent.parentId;
            }
            path = names.join(' › ');
        }
        return {
            externalId: category.id,
            name: category.name,
            parentId: category.parentId && categories.has(category.parentId) ? category.parentId : null,
            path,
            leaf: category.leaf,
            searchPath: normalizeCategoryName(path),
        };
    });
}

export function normalizeCategoryName(value: string) {
    return value.toLocaleLowerCase('pl-PL').normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ł', 'l');
}
