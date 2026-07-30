-- 002 — Ajoute users.is_admin (idempotent, compatible MySQL et MariaDB)
SET @has_is_admin := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'is_admin');
SET @ddl_is_admin := IF(@has_is_admin = 0,
  'ALTER TABLE users ADD COLUMN is_admin TINYINT(1) NOT NULL DEFAULT 0',
  'DO 0');
PREPARE stmt_is_admin FROM @ddl_is_admin;
EXECUTE stmt_is_admin;
DEALLOCATE PREPARE stmt_is_admin;
