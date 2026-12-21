import type { BolmaPublicationDTO } from '../schemas/bolma.schema';

export interface BolmaProductInput {
    sku: string;
    length: number;
    weight: number;
    title: string | null;
    warehouseLocation: string;
    department?: string;
    grossPrice: number;
    quantity: number;
}

export type BolmaProductListing = Pick<BolmaPublicationDTO['fitments'][number], 'carModelId' | 'carGenerationId'> & {
    externalId: string;
    categoryId: string;
};

export type BolmaProductVehicle = BolmaPublicationDTO['fitments'][number] & {
    brand: string;
    modelCategory: string;
    modelTitles: ReadonlySet<string>;
    sourceIds: ReadonlySet<string>;
};
