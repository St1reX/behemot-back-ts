import type { ZodType, ZodTypeDef } from 'zod';
import { throwPrestashopError, throwPrestashopResponseError } from './prestashop.errors';

type ReadOptions = {
    query?: Record<string, string>;
    shopId?: string;
    notFoundMessage?: string;
};

type PatchOptions = {
    shopId: string;
    xml: string;
    notFoundMessage: string;
};

export function requestPrestashop<T>(baseUrl: string, apiKey: string, path: string, schema: ZodType<T, ZodTypeDef, unknown>, options: ReadOptions): Promise<T>;
export function requestPrestashop(baseUrl: string, apiKey: string, path: string, schema: null, options: PatchOptions): Promise<void>;
export async function requestPrestashop<T>(
    baseUrl: string, apiKey: string, path: string, schema: ZodType<T, ZodTypeDef, unknown> | null, options: ReadOptions | PatchOptions,
) {
    const url = new URL(path, baseUrl);
    const xml = 'xml' in options ? options.xml : undefined;
    if (schema) {
        url.search = new URLSearchParams({ ...('query' in options ? options.query : {}), output_format: 'JSON' }).toString();
    }
    if (options.shopId) url.searchParams.set('id_shop', options.shopId);

    try {
        const response = await fetch(url, {
            method: xml === undefined ? 'GET' : 'PATCH',
            headers: {
                Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}`,
                'User-Agent': 'Behemot/1.0',
                ...(xml === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/xml' }),
            },
            body: xml,
            signal: AbortSignal.timeout(10_000),
            redirect: 'error',
        });
        if (!response.ok || !schema) {
            await response.body?.cancel().catch(() => undefined);
            if (!response.ok) throwPrestashopResponseError(response.status, xml === undefined ? 'GET' : 'PATCH', options.notFoundMessage);
            return;
        }
        return schema.parse(await response.json());
    } catch (error) {
        throwPrestashopError(error);
    }
}
