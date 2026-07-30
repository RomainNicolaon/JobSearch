import fs from 'fs';
import mysql from 'mysql2/promise';
import path from 'path';
import { env } from '../src/config/env';

async function main(): Promise<void> {
  const sql = fs.readFileSync(path.join(__dirname, '../db/schema.sql'), 'utf8');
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
  await connection.query(sql);
  await connection.end();
  console.log(`Base « ${env.db.database} » initialisée : tables users, saved_searches, applications, notifications, alerted_offers.`);
}

main().catch((err) => {
  console.error("Échec de l'initialisation :", err);
  process.exit(1);
});
