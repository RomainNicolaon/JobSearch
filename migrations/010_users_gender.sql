-- 010 — Genre du candidat, pour accorder les lettres (« ravi » / « ravie »).
ALTER TABLE users ADD COLUMN IF NOT EXISTS gender ENUM('M', 'F') NULL;
