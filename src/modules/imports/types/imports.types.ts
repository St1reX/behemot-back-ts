import type { ImportProductDTO } from '../../product/schemas/product.schema';
import type { SeedVehicle } from '../../../shared/utils/vehicleCatalog';

export interface BolmaVehicleSyncRecord {
    entity: 'brands' | 'models' | 'generations';
    id: string;
    brand: string;
    model: string | null;
    startProduction: number | null;
    endProduction: number | null;
    status: 'created' | 'existing';
}

export interface BolmaVehicleSync {
    records: BolmaVehicleSyncRecord[];
    vehicles: SeedVehicle[];
}

export type ImportSource = 'bolma' | 'optima';

export interface ImportConfiguration {
    id: ImportSource;
    name: string;
    engine: string;
    isConfigured: boolean;
}

export interface BolmaConfiguration extends ImportConfiguration {
    id: 'bolma';
    sslEnabled: boolean;
}

export type ProductImportValues = Partial<Pick<ImportProductDTO,
    'customName' | 'price' | 'weight' | 'length' | 'width' | 'height'>>;

export interface OptimaConfiguration extends ImportConfiguration {
    id: 'optima';
    priceList: number;
    priceType: string;
    currency: string;
}

export interface ProductImportProgress {
    stage: 'loading' | 'vehicles' | 'updating' | 'reporting';
    total: number;
    processed: number;
    counts: Record<ProductImportStatus, number>;
}

export interface ProductImportCompletion {
    importId: string;
    total: number;
    processed: number;
    summary: ProductImportSummary;
}

export type ProductImportEvent =
    | ({ type: 'progress' } & ProductImportProgress)
    | ({ type: 'complete' } & ProductImportCompletion)
    | { type: 'heartbeat' }
    | { type: 'error'; message: string };

export type ProductImportStatus = 'created' | 'updated' | 'existing' | 'skipped' | 'conflict' | 'error';

export interface ProductImportResult {
    status: ProductImportStatus;
    message: string;
    productId?: string;
    warnings?: string[];
    mappedProduct?: ImportProductDTO;
    departmentLabel?: string | null;
    fitmentLabels?: string[];
    dataBefore?: ProductImportValues;
    dataAfter?: ProductImportValues;
    productSnapshot?: ProductImportValues;
}

export interface ProductImportRecord {
    recordNumber: number;
    sourceId: string | null;
    sku: string | null;
    result: ProductImportResult;
}

export interface ProductImportSummary {
    completed: boolean;
    startedAt: string;
    finishedAt: string;
    counts: Record<ProductImportStatus, number>;
    fatalError?: string;
}
