import type { ZodType, ZodTypeDef } from 'zod';
import { throwAllegroError } from './allegro.errors';
import { parseAllegroResponse } from './allegro.response';

type RequestOptions = {
    query?: Record<string, string>;
    post?: object;
    patch?: object;
    upload?: Blob;
    method?: 'DELETE';
    redirect?: 'manual';
    acceptLanguage?: string;
};

export async function requestAllegro<T>(
    baseUrl: string, accessToken: string, path: string,
    read: ZodType<T, ZodTypeDef, unknown> | ((response: Response) => Promise<T>), options: RequestOptions = {},
): Promise<T> {
    try {
        const url = new URL(path, baseUrl);
        if (options.query) url.search = new URLSearchParams(options.query).toString();

        const mediaType = 'application/vnd.allegro.public.v1+json';
        const json = options.post ?? options.patch;
        const response = await fetch(url, {
            method: options.method ?? (options.upload || options.post ? 'POST' : options.patch ? 'PATCH' : 'GET'),
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: mediaType,
                'User-Agent': 'Behemot/1.0',
                ...(json && { 'Content-Type': mediaType }),
                ...(options.upload && { 'Content-Type': options.upload.type }),
                ...(options.acceptLanguage && { 'Accept-Language': options.acceptLanguage }),
            },
            body: options.upload ?? (json && JSON.stringify(json)),
            signal: AbortSignal.timeout(10_000),
            redirect: options.redirect ?? 'error',
        });
        return await (typeof read === 'function' ? read(response) : parseAllegroResponse(response, read));
    } catch (error) {
        throwAllegroError(error);
    }
}
