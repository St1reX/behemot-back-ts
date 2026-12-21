import { AsyncLocalStorage } from 'async_hooks';
import { isIPv4 } from 'node:net';

export function normalizeSourceIp(ip: string) {
   if (ip === '::1') return '127.0.0.1';
   const mapped = /^::ffff:(.+)$/i.exec(ip);
   return mapped && isIPv4(mapped[1]) ? mapped[1] : ip;
}

export interface RequestContext {
   requestId: string;
   sourceIp?: string;
   userId?: string;
}

export const requestContextStorage = new AsyncLocalStorage<RequestContext>();

export function getRequestContext() {
   return requestContextStorage.getStore();
}
