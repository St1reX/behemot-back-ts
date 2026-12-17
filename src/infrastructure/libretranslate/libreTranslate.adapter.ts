import { z } from 'zod';
import { env } from '../../config/env';
import { AppError, ErrorNames } from '../../errors/errorHandler';

const translatedTextSchema = z.string().trim().min(1);
const translationResponseSchema = z.object({ translatedText: z.unknown() });

export function translateWithLibreTranslate(
    text: string,
    source: string,
    target: string,
    format: 'text' | 'html',
    signal = AbortSignal.timeout(50_000),
) {
    return requestTranslation(text, source, target, format, translatedTextSchema, signal);
}

export function translateBatchWithLibreTranslate(texts: string[], source: string, target: string, signal: AbortSignal) {
    return requestTranslation(texts, source, target, 'text', z.array(translatedTextSchema).length(texts.length), signal);
}

async function requestTranslation<T>(
    text: string | string[],
    source: string,
    target: string,
    format: 'text' | 'html',
    schema: z.ZodType<T>,
    signal: AbortSignal,
) {
    try {
        const response = await fetch(`http://127.0.0.1:${env.LIBRETRANSLATE_PORT}/translate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ q: text, source, target, format }),
            signal,
        });
        if (!response.ok) throw new Error(`LibreTranslate HTTP ${response.status}`);
        const { translatedText } = translationResponseSchema.parse(await response.json());
        return schema.parse(translatedText);
    } catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError') {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 504, 'LibreTranslate nie zdążył przygotować tłumaczenia.');
        }
        throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'LibreTranslate nie zwrócił poprawnego tłumaczenia.');
    }
}
