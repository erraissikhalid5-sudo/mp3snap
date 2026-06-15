import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { config } from './index.js';
import * as schema from '../models/schema.js';
import logger from '../utils/logger.js';

const pool = new Pool({
  connectionString: config.databaseUrl,
});

pool.on('error', (err) => {
  logger.error('PostgreSQL pool error:', err);
});

export const db = drizzle(pool, { schema });
