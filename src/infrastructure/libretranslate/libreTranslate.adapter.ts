import { z } from 'zod';
import { env } from '../../config/env';
import { AppError, ErrorNames } from '../../errors/errorHandler';

const translationResponseSchema = z.object({ translatedText: z.string().trim().min(1) });

export async function translateWithLibreTranslate(
    text: string,
    source: string,
    target: string,
    format: 'text' | 'html',
) {
    try {
        const response = await fetch(`http://127.0.0.1:${env.LIBRETRANSLATE_PORT}/translate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ q: text, source, target, format }),
            signal: AbortSignal.timeout(50_000),
        });
        if (!response.ok) throw new Error(`LibreTranslate HTTP ${response.status}`);
        return translationResponseSchema.parse(await response.json()).translatedText;
    } catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError') {
            throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 504, 'LibreTranslate nie zdążył przygotować tłumaczenia.');
        }
        throw new AppError(ErrorNames.EXTERNAL_SERVICE_ERROR, 502, 'LibreTranslate nie zwrócił poprawnego tłumaczenia.');
    }
}
