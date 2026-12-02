import { z } from 'zod';
import { ImportProductSchema } from '../../product/schemas/product.schema';
import { OPTIMA_PRICE } from '../config/imports.config';

const decimalText = z.string().nullable();
export const OptimaProductRowSchema = z.object({
    sourceId: z.string().regex(/^[1-9]\d*$/u),
    sku: z.string().trim().min(1),
    customName: z.string().nullable(),
    price: decimalText,
    priceType: z.number().int().nullable(),
    currency: z.string().nullable(),
    weight: decimalText,
    length: decimalText,
    width: decimalText,
    height: decimalText,
});

export type OptimaProductRow = z.infer<typeof OptimaProductRowSchema>;

const productPatchSchema = ImportProductSchema.pick({
    customName: true, price: true, weight: true, length: true, width: true, height: true,
}).partial();

export function mapOptimaProduct(row: OptimaProductRow) {
    const candidate: z.infer<typeof productPatchSchema> = {};
    const warnings: string[] = [];
    const labels = { price: 'Cena', weight: 'Waga', length: 'Długość', width: 'Szerokość', height: 'Wysokość' };
    if (row.customName?.trim()) candidate.customName = row.customName.trim();
    else warnings.push('Brak nazwy w Optimie; pozostawiono obecną nazwę.');

    for (const field of ['price', 'weight', 'length', 'width', 'height'] as const) {
        if (field === 'price' && (row.priceType !== OPTIMA_PRICE.type || row.currency?.trim() !== OPTIMA_PRICE.currency)) {
            warnings.push(`Brak ceny ${OPTIMA_PRICE.label} w ${OPTIMA_PRICE.currency} w cenniku ${OPTIMA_PRICE.number}; pozostawiono obecną cenę.`);
            continue;
        }
        const text = row[field];
        if (text === null || Number(text) === 0) {
            warnings.push(`${labels[field]}: brak wartości lub zero w Optimie; pozostawiono obecną wartość.`);
            continue;
        }
        // SQL returns decimal text; the product schema rejects unsupported precision without rounding.
        candidate[field] = Number(text);
    }
    return { data: productPatchSchema.parse(candidate), warnings };
}
