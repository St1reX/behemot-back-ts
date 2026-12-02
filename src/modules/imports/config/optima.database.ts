import { ConnectionPool } from 'mssql';
import { env } from '../../../config/env';
import { appWinston } from '../../../config/logger/appWinston';
import { AppError, ErrorNames } from '../../../errors/errorHandler';

let pool: ConnectionPool | undefined;

export function isOptimaConfigured(): boolean {
    return Boolean(env.OPTIMA_SQL_HOST && env.OPTIMA_SQL_DATABASE && env.OPTIMA_SQL_USERNAME && env.OPTIMA_SQL_PASSWORD);
}

export async function getOptimaDatabasePool(): Promise<ConnectionPool> {
    if (!isOptimaConfigured()) throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Uzupełnij konfigurację połączenia z bazą Optimy w .env backendu.');
    if (!pool) {
        pool = new ConnectionPool({
            server: env.OPTIMA_SQL_HOST,
            port: env.OPTIMA_SQL_PORT,
            database: env.OPTIMA_SQL_DATABASE,
            user: env.OPTIMA_SQL_USERNAME,
            password: env.OPTIMA_SQL_PASSWORD,
            connectionTimeout: env.OPTIMA_SQL_CONNECT_TIMEOUT_MS,
            requestTimeout: env.OPTIMA_SQL_REQUEST_TIMEOUT_MS,
            options: { encrypt: env.OPTIMA_SQL_ENCRYPT, trustServerCertificate: env.OPTIMA_SQL_TRUST_SERVER_CERTIFICATE },
            pool: { min: 0, max: 3 },
        });
        pool.on('error', (error: Error) => { appWinston.error(`Optima SQL pool: ${error.message}`); });
    }
    return pool.connect();
}

export async function closeOptimaDatabasePool(): Promise<void> {
    if (pool) await pool.close();
}
