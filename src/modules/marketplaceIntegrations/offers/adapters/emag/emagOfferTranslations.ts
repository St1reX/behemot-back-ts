import { AppError } from '../../../../../errors/errorHandler';
import { translateBatchWithLibreTranslate, translateWithLibreTranslate } from '../../../../../infrastructure/libretranslate/libreTranslate.adapter';
import { hasListingText, sanitizeListingHtml } from '../../../../productListingTemplate/utils/rendering/listingHtml';

export const emagMarketLanguages = { RO: 'ro_RO', BG: 'bg_BG', HU: 'hu_HU' } as const;
export const emagParameterTranslationWarning = 'Nie udało się przetłumaczyć wszystkich parametrów eMAG. Pozostałe wartości są widoczne w oryginale.';

export async function translateEmagPreview(title: string, description: string) {
    const translate = async (target: 'ro' | 'hu' | 'bg') => {
        const [translatedTitle, translatedDescription] = await Promise.all([
            translateWithLibreTranslate(title, 'pl', target, 'text'),
            translateWithLibreTranslate(description, 'pl', target, 'html'),
        ]);
        return { title: translatedTitle, description: translatedDescription };
    };
    const [RO, HU, BG] = await Promise.all([translate('ro'), translate('hu'), translate('bg')]);
    return { RO, HU, BG };
}

export async function translateEmagContent(
    content: { title?: string; description?: string },
    source: string,
    target: string,
    signal?: AbortSignal,
) {
    const description = content.description === undefined ? undefined : sanitizeListingHtml(content.description, true, ['h1']);
    const [title, translatedDescription] = await Promise.all([
        content.title?.trim() && source !== target
            ? translateWithLibreTranslate(content.title, source, target, 'text', signal)
            : content.title,
        description && source !== target && hasListingText(description)
            ? translateWithLibreTranslate(description, source, target, 'html', signal)
            : description,
    ]);
    return {
        title,
        description: translatedDescription === undefined ? undefined : sanitizeListingHtml(translatedDescription, true, ['h1']),
    };
}

export async function translateEmagParameterLabels(groups: { source: string; labels: string[] }[]) {
    const labelsBySource = new Map<string, Set<string>>();
    for (const { source, labels } of groups) {
        if (source === 'pl') continue;
        const distinct = labelsBySource.get(source) ?? new Set<string>();
        for (const label of labels) if (/\p{L}/u.test(label)) distinct.add(label);
        labelsBySource.set(source, distinct);
    }

    const translations = new Map<string, Map<string, string>>();
    const batches: { source: string; labels: string[] }[] = [];
    for (const [source, distinct] of labelsBySource) {
        translations.set(source, new Map());
        const labels = [...distinct];
        for (let offset = 0; offset < labels.length; offset += 25) {
            batches.push({ source, labels: labels.slice(offset, offset + 25) });
        }
    }

    let incomplete = false;
    const signal = AbortSignal.timeout(22_000);
    for (let offset = 0; offset < batches.length && !signal.aborted; offset += 4) {
        await Promise.all(batches.slice(offset, offset + 4).map(async ({ source, labels }) => {
            try {
                const translated = await translateBatchWithLibreTranslate(labels, source, 'pl', signal);
                labels.forEach((label, index) => translations.get(source)?.set(label, translated[index]));
            } catch (error) {
                if (!(error instanceof AppError)) throw error;
                incomplete = true;
            }
        }));
    }
    return { label: (source: string, value: string) => translations.get(source)?.get(value) ?? value, incomplete: incomplete || signal.aborted };
}
