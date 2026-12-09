import type { ZodType, ZodTypeDef } from 'zod';
import { throwPrestashopError, throwPrestashopResponseError } from './prestashop.errors';

type ReadOptions = {
    query?: Record<string, string>;
    shopId?: string;
};

type WriteOptions = { shopId: string } & (
    { xml: string } | { method: 'POST'; form: FormData } | { method: 'DELETE' }
);

export function requestPrestashop<T>(baseUrl: string, apiKey: string, path: string, schema: ZodType<T, ZodTypeDef, unknown>, options: ReadOptions): Promise<T>;
export function requestPrestashop(baseUrl: string, apiKey: string, path: string, schema: null, options: WriteOptions): Promise<void>;
export async function requestPrestashop<T>(
    baseUrl: string, apiKey: string, path: string, schema: ZodType<T, ZodTypeDef, unknown> | null, options: ReadOptions | WriteOptions,
) {
    const url = new URL(path, baseUrl);
    const xml = 'xml' in options ? options.xml : undefined;
    const method = 'method' in options ? options.method : xml === undefined ? 'GET' : 'PATCH';
    if (schema) {
        url.search = new URLSearchParams({ ...('query' in options ? options.query : {}), output_format: 'JSON' }).toString();
    }
    if (options.shopId) url.searchParams.set('id_shop', options.shopId);

    try {
        const response = await fetch(url, {
            method,
            headers: {
                Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}`,
                'User-Agent': 'Behemot/1.0',
                ...(schema ? { Accept: 'application/json' } : {}),
                ...(xml !== undefined ? { 'Content-Type': 'application/xml' } : {}),
            },
            body: 'form' in options ? options.form : xml,
            signal: AbortSignal.timeout(method === 'POST' ? 30_000 : 10_000),
            redirect: 'error',
        });
        if (!response.ok || !schema) {
            await response.body?.cancel().catch(() => undefined);
            if (!response.ok) throwPrestashopResponseError(response.status);
            return;
        }
        return schema.parse(await response.json());
    } catch (error) {
        throwPrestashopError(error);
    }
}
