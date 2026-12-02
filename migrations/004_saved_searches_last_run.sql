-- 004 — Date de dernière exécution des alertes d'une recherche.
-- NULL = jamais exécutée : la première exécution enregistre les offres existantes
-- sans notifier (évite une rafale de notifications à la création).
ALTER TABLE saved_searches ADD COLUMN last_run_at DATETIME NULL;

-- Les recherches qui ont déjà tourné ne doivent pas repasser par cette phase.
UPDATE saved_searches
SET last_run_at = NOW()
WHERE id IN (SELECT search_id FROM (SELECT DISTINCT search_id FROM alerted_offers) AS t);
