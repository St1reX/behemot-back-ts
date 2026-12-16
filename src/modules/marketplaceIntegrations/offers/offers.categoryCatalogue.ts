import { AppError } from '../../../errors/errorHandler';
import type { MarketplaceListingCategorySearchQuery } from './schemas/offers.schema';
import type { MarketplaceListingCategoriesQuery } from './types/offers.types';
import type {
    MarketplaceListingCategoriesPage, MarketplaceListingCategory, MarketplaceListingCategorySearch,
} from './types/offers.response.types';

type CategoryCatalogue = {
    categories: Map<string, MarketplaceListingCategory>;
    indexing: boolean;
    error: string | null;
    expiresAt: number;
    revision: number;
};

const catalogues = new Map<string, CategoryCatalogue>();

async function loadCategoryCatalogue(
    catalogue: CategoryCatalogue,
    loadPage: (query: MarketplaceListingCategoriesQuery) => Promise<MarketplaceListingCategoriesPage>,
    loadBranches?: (parentIds: (string | undefined)[]) => Promise<MarketplaceListingCategoriesPage[]>,
) {
    try {
        if (loadBranches) {
            const pending: (string | undefined)[] = [undefined];
            while (pending.length) {
                const batch = pending.splice(0, 6);
                const pages = await loadBranches(batch);
                for (const [index, page] of pages.entries()) {
                    const parentId = batch[index];
                    const parentPath = parentId ? catalogue.categories.get(parentId)?.path : undefined;
                    for (const category of page.categories) {
                        if (catalogue.categories.has(category.id)) continue;
                        const path = parentPath ? `${parentPath} › ${category.name}` : category.name;
                        catalogue.categories.set(category.id, { ...category, parentId: parentId ?? null, path });
                        if (!category.leaf) pending.push(category.id);
                    }
                }
                catalogue.revision++;
            }
        } else {
            let cursor: number | undefined;
            do {
                const page = await loadPage({ cursor, includeBranches: true });
                const previousSize = catalogue.categories.size;
                for (const category of page.categories) catalogue.categories.set(category.id, category);
                catalogue.revision++;
                if (page.nextCursor !== null && (page.nextCursor <= (cursor ?? 0) || previousSize === catalogue.categories.size)) {
                    throw new Error('Dostawca zwrócił nieprawidłową kolejną stronę katalogu.');
                }
                cursor = page.nextCursor ?? undefined;
            } while (cursor !== undefined);
        }
    } catch (error) {
        catalogue.error = error instanceof AppError ? error.message : 'Nie udało się pobrać pełnego katalogu kategorii.';
    } finally {
        catalogue.indexing = false;
        catalogue.expiresAt = Date.now() + (catalogue.error ? 30 : 120) * 60_000;
        catalogue.revision++;
    }
}

function normalizeCategoryName(value: string) {
    return value.toLocaleLowerCase('pl-PL').normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ł', 'l');
}

export function openListingCategorySearch(
    integrationId: string,
    { search, parentId, root, retry }: MarketplaceListingCategorySearchQuery,
    loadPage: (query: MarketplaceListingCategoriesQuery) => Promise<MarketplaceListingCategoriesPage>,
    loadBranches?: (parentIds: (string | undefined)[]) => Promise<MarketplaceListingCategoriesPage[]>,
) {
    const now = Date.now();
    for (const [id, catalogue] of catalogues) {
        if (!catalogue.indexing && catalogue.expiresAt <= now) catalogues.delete(id);
    }
    const existing = catalogues.get(integrationId);
    const catalogue = existing && !(retry && existing.error)
        ? existing
        : { categories: new Map<string, MarketplaceListingCategory>(), indexing: true, error: null, expiresAt: Infinity, revision: 0 };
    if (catalogue !== existing) {
        catalogues.set(integrationId, catalogue);
        void loadCategoryCatalogue(catalogue, loadPage, loadBranches);
    }

    const phrase = normalizeCategoryName(search ?? '');
    let revision = -1;
    let snapshot: MarketplaceListingCategorySearch | undefined;
    return () => {
        if (!snapshot || revision !== catalogue.revision) {
            snapshot = readCategorySearch(catalogue, phrase, parentId, root);
            revision = catalogue.revision;
        }
        return snapshot;
    };
}

function readCategorySearch(catalogue: CategoryCatalogue, phrase: string, parentId?: string, root?: boolean): MarketplaceListingCategorySearch {
    const rows = catalogue.categories;
    const candidates = phrase || parentId || root ? [...rows.values()].filter((row) => {
        if (phrase) return true;
        if (parentId) return row.parentId === parentId;
        return !row.parentId || (!catalogue.indexing && !rows.has(row.parentId));
    }) : [];
    const categories = candidates.map((row) => {
        if (row.path) return row;
        const path = [row.name];
        const visited = new Set([row.id]);
        let parentId = row.parentId;
        while (parentId && !visited.has(parentId)) {
            const parent = rows.get(parentId);
            if (!parent) break;
            visited.add(parent.id);
            path.unshift(parent.name);
            parentId = parent.parentId;
        }
        return { ...row, path: path.join(' › ') };
    }).filter((row) => !phrase || normalizeCategoryName(row.path ?? row.name).includes(phrase))
        .map((row) => ({ row, nameMatches: Number(normalizeCategoryName(row.name).includes(phrase)) }))
        .sort((a, b) => b.nameMatches - a.nameMatches || a.row.name.localeCompare(b.row.name, 'pl')
            || (a.row.path ?? '').localeCompare(b.row.path ?? '', 'pl'))
        .map(({ row }) => row);

    return { categories, indexing: catalogue.indexing, error: catalogue.error };
}
