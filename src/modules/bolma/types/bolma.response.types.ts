interface BolmaCategoryOption {
    id: string;
    label: string;
}

export interface BolmaCategoryOptions {
    categories: BolmaCategoryOption[];
    branches: BolmaCategoryOption[];
    matchedCategoryId: string | null;
}
