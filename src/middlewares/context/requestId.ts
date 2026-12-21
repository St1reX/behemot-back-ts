import { v4 as uuidv4 } from 'uuid';
import { Request, Response, NextFunction } from 'express';
import { isIP } from 'node:net';
import { isDevelopment } from '../../config/env';
import { normalizeSourceIp, requestContextStorage } from '../../infrastructure/requestContext/requestContext';

export function requestId(req: Request, res: Response, next: NextFunction) {
  const requestId = uuidv4();
  const peer = req.socket.remoteAddress;
  const viteIp = isDevelopment && peer && normalizeSourceIp(peer) === '127.0.0.1'
    ? req.get('X-Real-IP')
    : undefined;
  const sourceIp = viteIp && isIP(viteIp) ? viteIp : req.ip;

  req.id = requestId;
  res.setHeader('X-Request-ID', requestId);

  requestContextStorage.run(
    {
      requestId,
      sourceIp: sourceIp && normalizeSourceIp(sourceIp),
    },
    next
  );
}
