-- 011 — Boîte d'envoi personnelle : chaque utilisateur peut envoyer ses
-- candidatures depuis sa propre adresse (mot de passe chiffré, AES-256-GCM).
ALTER TABLE users ADD COLUMN IF NOT EXISTS smtp_email VARCHAR(255) NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS smtp_host VARCHAR(255) NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS smtp_port INT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS smtp_secure TINYINT(1) NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS smtp_user VARCHAR(255) NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS smtp_pass_enc TEXT NULL;
