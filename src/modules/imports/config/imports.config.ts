import type { BolmaConfiguration, OptimaConfiguration } from '../types/imports.types';

export const OPTIMA_PRICE = { number: 5, type: 2, label: 'brutto', currency: 'PLN' } as const;

export const bolmaImportConfiguration = {
    id: 'bolma',
    name: 'Katalog Bolmy',
    engine: 'MySQL',
} satisfies Omit<BolmaConfiguration, 'isConfigured' | 'sslEnabled'>;

export const optimaImportConfiguration = {
    id: 'optima',
    name: 'Comarch ERP Optima',
    engine: 'SQL Server',
    priceList: OPTIMA_PRICE.number,
    priceType: OPTIMA_PRICE.label,
    currency: OPTIMA_PRICE.currency,
} satisfies Omit<OptimaConfiguration, 'isConfigured'>;
