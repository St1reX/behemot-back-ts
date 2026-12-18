import { AppError, ErrorNames } from '../../../../errors/errorHandler';
import type { MarketplaceListingsPage } from '../../offers/types/offers.types';

export async function* readMarketplaceListingPages(
    read: (offset: number) => Promise<MarketplaceListingsPage>,
    pause: () => Promise<void>,
) {
    let offset = 0;
    while (true) {
        const page = await read(offset);
        yield page;
        if (page.nextOffset === null) return;
        if (page.nextOffset <= offset) {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'Integracja zwróciła nieprawidłową paginację ofert.');
        }
        offset = page.nextOffset;
        await pause();
    }
}
