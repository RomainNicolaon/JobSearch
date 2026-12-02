-- 008 — Critères complets d'une recherche sauvegardée (JSON : lieu, contrats, salaire, etc.).
-- Les anciennes colonnes restent lues pour les recherches créées avant.
ALTER TABLE saved_searches ADD COLUMN IF NOT EXISTS criteria TEXT NULL;
