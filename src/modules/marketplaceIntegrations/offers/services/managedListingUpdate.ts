import type { MarketplaceIntegrationChannel } from '@prisma/client';
import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import { ManagedListingUpdateSchema } from '../schemas/offersUpdate.schema';
import type { ManagedListingUpdate, MarketplaceListingUpdate } from '../types/offers.request.types';
import type { MarketplaceOffersService } from './offers.service';

type ListingEditOptions = Awaited<ReturnType<typeof MarketplaceOffersService.getListingEditOptions>>;

export function supportsManagedListingUpdate(channel: MarketplaceIntegrationChannel, change?: MarketplaceListingUpdate) {
    if (!change) return channel !== 'PRESTASHOP';
    return Boolean(channel === 'ALLEGRO' && change.allegro
        || channel === 'ERLI' && change.erli
        || channel === 'EMAG' && change.emag);
}

export function listingPriceUpdate(
    options: ListingEditOptions,
    price: number, account: string, priceChanged: boolean, retryPrice: boolean,
) {
    const current = 'price' in options ? options.price : null;
    const differs = current?.currency === 'PLN' && Number(current.amount) !== price;
    if (!retryPrice && !differs && (!priceChanged || current?.currency === 'PLN')) return;
    if (current?.currency !== 'PLN' || ('lockedFields' in options && (options.archived || options.lockedFields.includes('grossPrice')))) {
        throw new AppError(ErrorNames.VALIDATION_ERROR, 422, `Konto ${account} nie pozwala na zmianę ceny w PLN.`);
    }
    if (price <= 0) throw new AppError(ErrorNames.VALIDATION_ERROR, 422, 'Cena oferty musi być dodatnia.');
    return price.toFixed(2);
}

export function validateListingUpdate(options: ListingEditOptions, input: ManagedListingUpdate) {
    if (input.allegro && 'parameterGroups' in options) {
        const { categoryId, parametersCategoryId, parameters } = input.allegro;
        if ((categoryId && !options.categoryOptions.some(({ id }) => id === categoryId))
            || (parameters && (parametersCategoryId !== options.category.id || parameters.some((change) => {
                const group = options.parameterGroups.find(({ productIndex, productId }) =>
                    productIndex === (change.productIndex ?? null) && productId === (change.productId ?? null));
                return !group?.parameters.some((field) => field.id === change.id && field.editable);
            })))) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Kategoria lub parametry Allegro są niedostępne. Odśwież formularz.');
        }
    }
    if (input.emag && (!('documentation' in options) || !options.documentation?.canLoadParameters
        || options.documentation.version !== input.emag.version)) {
        throw new AppError(ErrorNames.CONFLICT, 409, 'Dokumentacja eMAG jest niedostępna lub zmieniła się. Odśwież formularz.');
    }
    if (input.erli && (!('lockedFields' in options) || options.archived || options.lockedFields.includes('parameters')
        || options.categoryParameters?.version !== input.erli.parameters?.version)) {
        throw new AppError(ErrorNames.CONFLICT, 409, 'Parametry ERLI są niedostępne lub zmieniły się. Odśwież formularz.');
    }
}

function mergeParameters<T>(previous: T[], changes: T[], key: (parameter: T) => string) {
    return [...new Map([...previous, ...changes].map((parameter) => [key(parameter), parameter])).values()];
}

export function mergeListingUpdate(previous: ManagedListingUpdate, changes: ManagedListingUpdate) {
    const input = { ...previous, ...changes };
    if (previous.content && changes.content) input.content = { ...previous.content, ...changes.content };
    if (previous.allegro && changes.allegro) {
        const old = previous.allegro;
        const next = changes.allegro;
        if (next.parameters && (old.categoryId ?? old.parametersCategoryId) !== next.parametersCategoryId) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Najpierw rozwiąż konflikt kategorii Allegro.');
        }
        // An explicit switch to a different category supersedes the old category's parameters.
        if (old.parameters && (next.categoryId ?? next.parametersCategoryId) === old.parametersCategoryId) {
            input.allegro = { ...old, ...next, parameters: mergeParameters(old.parameters, next.parameters ?? [],
                ({ id, productIndex, productId }) => JSON.stringify([id, productIndex, productId])) };
        }
    }
    const erli = changes.erli?.parameters;
    if (previous.erli?.parameters && erli) {
        if (previous.erli.parameters.categoryId !== erli.categoryId) {
            throw new AppError(ErrorNames.CONFLICT, 409, 'Kategoria ERLI zmieniła się. Sprawdź oczekujące parametry.');
        }
        input.erli = { ...previous.erli, ...changes.erli, parameters: {
            ...erli, changes: mergeParameters(previous.erli.parameters.changes, erli.changes, ({ id }) => id),
        } };
    }
    if (previous.emag?.parameters && changes.emag?.parameters) {
        input.emag = { ...previous.emag, ...changes.emag, parameters: mergeParameters(
            previous.emag.parameters, changes.emag.parameters, ({ id, tag }) => JSON.stringify([id, tag]),
        ) };
    }
    const merged = ManagedListingUpdateSchema.safeParse(input);
    if (!merged.success) throw new AppError(ErrorNames.CONFLICT, 409, 'Nie można połączyć korekty z oczekującą aktualizacją oferty.');
    return merged.data;
}
