export interface BolmaProductInput {
    sku: string;
    title: string | null;
    carModelId?: string | null;
    carGenerationId?: string | null;
    warehouseLocation: string;
    department?: string;
    quantity: number;
}
