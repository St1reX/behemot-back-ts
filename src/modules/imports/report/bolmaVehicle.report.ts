import ExcelJS from 'exceljs';
import { sourceCategories, sourceNotes } from '../../../shared/constants/vehicleCatalog.constants';
import type { BolmaVehicleSync } from '../types/imports.types';

export function addBolmaVehicleSheets(workbook: ExcelJS.stream.xlsx.WorkbookWriter, sync?: BolmaVehicleSync): void {
    function addSheet(name: string, headers: string[], widths: number[]) {
        const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
        sheet.columns = headers.map((header, index) => ({ header, width: widths[index] ?? 25 }));
        const header = sheet.getRow(1);
        header.font = { name: 'Calibri', bold: true, color: { argb: 'FFFFFFFF' } };
        header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
        header.alignment = { vertical: 'middle', wrapText: true };
        header.height = 30;
        header.commit();
        return sheet;
    }

    function addRow(sheet: ExcelJS.Worksheet, values: (string | number | null)[]) {
        const row = sheet.addRow(values.map((value) => typeof value === 'string' ? value.slice(0, 32767) : value));
        row.font = { name: 'Calibri', size: 11 };
        row.alignment = { vertical: 'top', wrapText: true };
        row.height = 48;
        row.commit();
    }

    const summary = addSheet('Katalog pojazdów', ['Pozycja', 'Wartość'], [40, 110]);
    addRow(summary, ['Wynik etapu', sync ? 'Synchronizacja katalogu pojazdów zatwierdzona.'
        : 'Synchronizacja katalogu pojazdów nie została zatwierdzona lub jej wynik nie został zapisany w dzienniku. Sprawdź arkusz ERROR i audyt.']);
    addRow(summary, ['Źródło', 'Stały katalog pojazdów Bolmy — snapshot list dostarczonych 24.11.2026.']);
    addRow(summary, ['Zasady', 'Dopisujemy brakujące marki, modele i generacje. Istniejące dane i powiązania pozostają bez zmian.']);
    if (sync) {
        for (const [entity, label] of [['brands', 'Marki'], ['models', 'Modele'], ['generations', 'Generacje']] as const) {
            const records = sync.records.filter((record) => record.entity === entity);
            addRow(summary, [`${label} — utworzono`, records.filter((record) => record.status === 'created').length]);
            addRow(summary, [`${label} — istniejące`, records.filter((record) => record.status === 'existing').length]);
        }
    }
    summary.commit();

    for (const [entity, name] of [['brands', 'Marki'], ['models', 'Modele'], ['generations', 'Generacje']] as const) {
        const sheet = addSheet(name, ['ID', 'Marka', 'Model i wariant', 'Od', 'Do', 'Wynik'], [40, 28, 80, 14, 30, 25]);
        const records = sync?.records.filter((record) => record.entity === entity) ?? [];
        for (const record of records) {
            addRow(sheet, [record.id, record.brand, record.model, record.startProduction,
                record.startProduction === null ? null : record.endProduction ?? 'brak końca w źródle',
                record.status === 'created' ? 'Utworzono' : 'Istnieje — bez zmian']);
        }
        sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: records.length + 1, column: 6 } };
        sheet.commit();
    }

    const sources = addSheet('Źródła pojazdów', ['id_kat', 'Grupa w katalogu', 'Oryginalny tytuł', 'Marka docelowa',
        'Model i wariant', 'Od', 'Do', 'Uwagi'], [24, 34, 85, 28, 80, 14, 30, 105]);
    let sourceCount = 0;
    for (const vehicle of sync?.vehicles ?? []) {
        for (const id of vehicle.sourceIds) {
            const [group, title] = sourceCategories[id];
            addRow(sources, [id, group, title, vehicle.brand, vehicle.model, vehicle.startProduction,
                vehicle.startProduction === null ? null : vehicle.endProduction ?? 'brak końca w źródle', sourceNotes[id] ?? null]);
            sourceCount++;
        }
    }
    sources.autoFilter = { from: { row: 1, column: 1 }, to: { row: sourceCount + 1, column: 8 } };
    sources.commit();
}
