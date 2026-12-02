import type { Response } from 'express';

export function createNdjsonStream<T>(res: Response, heartbeatEvent: T) {
    let disconnected = false;
    const onClose = () => { disconnected = true; };
    res.on('close', onClose);
    res.on('error', onClose);
    res.setTimeout(0);

    function send(event: T, transient = false): void {
        if (disconnected || res.writableEnded) return;
        // Intermediate snapshots can be skipped while a slow client drains the buffer.
        if (transient && res.writableNeedDrain) return;
        if (!res.headersSent) {
            res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store, no-transform');
            res.setHeader('X-Accel-Buffering', 'no');
            res.flushHeaders();
        }
        res.write(`${JSON.stringify(event)}\n`);
    }

    const heartbeat = setInterval(() => {
        if (res.headersSent) send(heartbeatEvent, true);
    }, 15_000);
    heartbeat.unref();

    return {
        send,
        isDisconnected: () => disconnected,
        end: () => { if (!disconnected && !res.writableEnded) res.end(); },
        dispose: () => {
            clearInterval(heartbeat);
            res.off('close', onClose);
            res.off('error', onClose);
        },
    };
}
