import fs from 'fs';
import mysql from 'mysql2/promise';
import path from 'path';
import { env } from '../config/env';

const MIGRATIONS_DIR = path.join(process.cwd(), 'migrations');

export interface MigrateOptions {
  /** Tente CREATE DATABASE (serveur local). Refusé sans gravité sur un mutualisé. */
  createDatabase?: boolean;
  log?: (message: string) => void;
}

/**
 * Applique, dans l'ordre, les fichiers migrations/*.sql pas encore appliqués.
 * Un verrou MySQL (GET_LOCK) empêche deux processus de migrer en même temps.
 * Retourne le nombre de migrations appliquées.
 */
export async function runMigrations(opts: MigrateOptions = {}): Promise<number> {
  const log = opts.log ?? console.log;
  const connection = await mysql.createConnection({
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    multipleStatements: true,
    charset: 'utf8mb4_unicode_ci',
  });

  try {
    if (opts.createDatabase) {
      try {
        await connection.query(
          `CREATE DATABASE IF NOT EXISTS \`${env.db.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
        );
      } catch {
        log(`(CREATE DATABASE refusé — la base « ${env.db.database} » doit déjà exister, on continue)`);
      }
    }
    await connection.query(`USE \`${env.db.database}\``);

    const [[lock]] = await connection.query<mysql.RowDataPacket[]>(
      "SELECT GET_LOCK('jobsearch_migrations', 60) AS ok",
    );
    if (lock.ok !== 1) throw new Error('Impossible d\'obtenir le verrou de migration (un autre processus migre ?).');

    try {
      await connection.query(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
           name VARCHAR(255) NOT NULL PRIMARY KEY,
           applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
         ) ENGINE=InnoDB`,
      );

      const [appliedRows] = await connection.query<mysql.RowDataPacket[]>('SELECT name FROM schema_migrations');
      const applied = new Set(appliedRows.map((r) => r.name as string));

      const files = fs
        .readdirSync(MIGRATIONS_DIR)
        .filter((f) => f.endsWith('.sql'))
        .sort();

      let count = 0;
      for (const file of files) {
        if (applied.has(file)) continue;
        const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8').trim();
        if (sql) {
          try {
            await connection.query(sql);
          } catch (err) {
            throw new Error(`Migration ${file} en échec : ${(err as Error).message}`, { cause: err });
          }
        }
        await connection.query('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
        log(`+ migration appliquée : ${file}`);
        count += 1;
      }
      return count;
    } finally {
      await connection.query("SELECT RELEASE_LOCK('jobsearch_migrations')");
    }
  } finally {
    await connection.end();
  }
}
