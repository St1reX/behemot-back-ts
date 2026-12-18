import ExcelJS from 'exceljs';
import { NIGHTLY_SYNC_TIME_ZONE, type NightlySyncRow } from '../types/nightlySync.types';

const sheetNames = {
    legacy: 'Zmiany legacy',
    conflict: 'Konflikty',
    category: 'Kategorie',
    error: 'Błędy',
} satisfies Record<NightlySyncRow['kind'], string>;

export async function buildMarketplaceNightlySyncReport(rows: NightlySyncRow[], startedAt: Date, finishedAt: Date) {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Behemot';
    workbook.created = startedAt;
    const counts = { legacy: 0, conflict: 0, category: 0, error: 0 };
    const summary = workbook.addWorksheet('Podsumowanie');
    summary.columns = [{ width: 40 }, { width: 36 }];
    summary.addRow(['Nocna synchronizacja marketplace']);
    summary.getRow(1).font = { bold: true, size: 15 };
    const dateOptions = { timeZone: NIGHTLY_SYNC_TIME_ZONE };
    summary.addRow(['Rozpoczęcie', startedAt.toLocaleString('pl-PL', dateOptions)]);
    summary.addRow(['Zakończenie', finishedAt.toLocaleString('pl-PL', dateOptions)]);
    summary.addRow(['Strefa czasowa', NIGHTLY_SYNC_TIME_ZONE]);

    for (const kind of Object.keys(sheetNames) as NightlySyncRow['kind'][]) {
        const sheet = workbook.addWorksheet(sheetNames[kind], { views: [{ state: 'frozen', ySplit: 1 }] });
        sheet.columns = [
            { header: 'Integracja', width: 32 }, { header: 'ID w integracji', width: 24 },
            { header: 'SKU', width: 25 }, { header: 'ID produktu', width: 38 },
            { header: 'Pole', width: 24 }, { header: 'Behemot / przed', width: 44 },
            { header: 'Marketplace / po', width: 44 }, { header: 'Uwagi', width: 64 },
        ];
        sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
        sheet.autoFilter = 'A1:H1';
        for (const row of rows) {
            if (row.kind !== kind) continue;
            sheet.addRow([row.account, row.externalId, row.sku, row.productId, row.field, row.before, row.after, row.message]
                .map((value) => value && value.length > 32_767 ? `${value.slice(0, 32_764)}…` : value ?? ''));
            counts[kind]++;
        }
        summary.addRow([sheetNames[kind], counts[kind]]);
    }

    return { counts, content: Buffer.from(await workbook.xlsx.writeBuffer()) };
}
