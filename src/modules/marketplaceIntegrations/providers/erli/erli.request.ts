import type { ZodType, ZodTypeDef } from 'zod';
import { throwErliError, throwErliResponseError } from './erli.errors';

type RequestOptions = {
    method?: 'GET' | 'POST' | 'PATCH';
    body?: object;
    notFoundMessage?: string;
};

export function requestErli<T>(baseUrl: string, token: string, path: string, schema: ZodType<T, ZodTypeDef, unknown>, options?: RequestOptions): Promise<T>;
export function requestErli(baseUrl: string, token: string, path: string, schema: null, options: RequestOptions): Promise<void>;
export async function requestErli<T>(baseUrl: string, token: string, path: string, schema: ZodType<T, ZodTypeDef, unknown> | null, options: RequestOptions = {}) {
    try {
        const response = await fetch(new URL(path, baseUrl), {
            method: options.method ?? 'GET',
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json',
                'User-Agent': 'Behemot/1.0',
                ...(options.body && { 'Content-Type': 'application/json' }),
            },
            body: options.body && JSON.stringify(options.body),
            signal: AbortSignal.timeout(10_000),
            redirect: 'error',
        });
        if (!response.ok || !schema) {
            await response.body?.cancel().catch(() => undefined);
            if (!response.ok) throwErliResponseError(response.status, options.notFoundMessage);
            return;
        }
        return schema.parse(await response.json());
    } catch (error) {
        throwErliError(error);
    }
}
