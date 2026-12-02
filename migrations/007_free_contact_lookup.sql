-- 007 — Recherche de contact gratuite (registre + site web) à la place de Hunter.io.
-- contact_source accepte désormais 'site' (adresse publiée) et 'devine' (adresse déduite).
ALTER TABLE pending_applications MODIFY contact_source VARCHAR(20) NOT NULL;
ALTER TABLE company_contacts MODIFY source VARCHAR(20) NOT NULL DEFAULT 'site';
