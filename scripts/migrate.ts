import fs from 'fs';
import mysql from 'mysql2/promise';
import path from 'path';
import { env } from '../src/config/env';

const MIGRATIONS_DIR = path.join(__dirname, '../migrations');

async function main(): Promise<void> {
  const connection = await mysql.createConnection({
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    multipleStatements: true,
  });

  // Sur un serveur local on crée la base ; sur un hébergement mutualisé
  // elle existe déjà (créée via cPanel) et CREATE DATABASE est refusé.
  try {
    await connection.query(
      `CREATE DATABASE IF NOT EXISTS \`${env.db.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
  } catch {
    console.log(`(CREATE DATABASE refusé — la base « ${env.db.database} » doit déjà exister, on continue)`);
  }
  await connection.query(`USE \`${env.db.database}\``);

  // Table de suivi des migrations déjà appliquées.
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
    if (applied.has(file)) {
      console.log(`= déjà appliquée : ${file}`);
      continue;
    }
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8').trim();
    if (sql) {
      await connection.query(sql);
    }
    await connection.query('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
    console.log(`+ appliquée : ${file}`);
    count += 1;
  }

  await connection.end();
  console.log(
    count === 0
      ? 'Base à jour, aucune migration à appliquer.'
      : `${count} migration(s) appliquée(s) sur « ${env.db.database} ».`,
  );
}

main().catch((err) => {
  console.error('Échec de la migration :', err);
  process.exit(1);
});
