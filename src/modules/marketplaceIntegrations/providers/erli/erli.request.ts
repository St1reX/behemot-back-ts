import { ZodError, type ZodType, type ZodTypeDef } from 'zod';
import { errorWinston } from '../../../../config/logger/errorWinston';
import { throwErliError, throwErliResponseError } from './erli.errors';

type RequestOptions = {
    method?: 'GET' | 'POST' | 'PATCH';
    body?: object;
    debugCategoryParameters?: boolean;
    timeoutMs?: number;
};

export function requestErli<T>(baseUrl: string, token: string, path: string, schema: ZodType<T, ZodTypeDef, unknown>, options?: RequestOptions): Promise<T>;
export function requestErli(baseUrl: string, token: string, path: string, schema: null, options: RequestOptions): Promise<void>;
export async function requestErli<T>(baseUrl: string, token: string, path: string, schema: ZodType<T, ZodTypeDef, unknown> | null, options: RequestOptions = {}) {
    const method = options.method ?? 'GET';
    const categoryId = options.body && 'categoryId' in options.body && typeof options.body.categoryId === 'number'
        ? options.body.categoryId : undefined;
    let response: Response | undefined;
    try {
        response = await fetch(new URL(path, baseUrl), {
            method,
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json',
                'User-Agent': 'Behemot/1.0',
                ...(options.body && { 'Content-Type': 'application/json' }),
            },
            body: options.body && JSON.stringify(options.body),
            signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
            redirect: 'error',
        });
        // Tymczasowa diagnostyka integracji parametrów ERLI.
        if (!response.ok && options.debugCategoryParameters) {
            const body = await response.text().catch(() => undefined);
            errorWinston.error('[ERLI parametry kategorii] Błąd HTTP', {
                method, path, categoryId, status: response.status, requestId: response.headers.get('x-request-id'),
                responseBody: (token ? body?.replaceAll(token, '[ukryto]') : body)?.slice(0, 4000),
            });
            throwErliResponseError(response.status);
        }
        if (!response.ok || !schema) {
            await response.body?.cancel().catch(() => undefined);
            if (!response.ok) throwErliResponseError(response.status);
            return;
        }
        return schema.parse(await response.json());
    } catch (error) {
        if (options.debugCategoryParameters && response?.ok !== false) {
            const cause = error instanceof Error ? error.cause : undefined;
            const issues = error instanceof ZodError ? error.issues.slice(0, 10).flatMap((issue) =>
                issue.code === 'invalid_union' ? issue.unionErrors.flatMap((branch) => branch.issues.slice(0, 5)) : [issue]) : [];
            errorWinston.error('[ERLI parametry kategorii] Błąd odczytu odpowiedzi', {
                method, path, categoryId, status: response?.status, requestId: response?.headers.get('x-request-id'),
                errorName: error instanceof Error ? error.name : undefined,
                causeCode: cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined,
                issues: issues.slice(0, 30).map((issue) => ({
                    path: issue.path,
                    code: issue.code,
                    ...(issue.code === 'invalid_type' && { expected: issue.expected, received: issue.received }),
                })),
            });
        }
        throwErliError(error);
    }
}
