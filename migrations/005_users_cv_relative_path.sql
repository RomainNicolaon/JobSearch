-- 005 — cv_path ne contient plus qu'un nom de fichier, relatif au dossier d'upload
-- (UPLOAD_DIR). Les chemins absolus survivaient mal à un changement de dossier.
UPDATE users
SET cv_path = SUBSTRING_INDEX(SUBSTRING_INDEX(cv_path, '/', -1), '\', -1)
WHERE cv_path IS NOT NULL;
