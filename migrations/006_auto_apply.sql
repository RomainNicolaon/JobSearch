-- 006 — Candidatures préparées automatiquement + contacts RH/tech trouvés via Hunter.io.
-- Syntaxe IF NOT EXISTS de MariaDB (base o2switch) : la migration peut être rejouée sans erreur.

-- Contacts trouvés par entreprise et par catégorie de poste (cache, y compris « rien trouvé »).
CREATE TABLE IF NOT EXISTS company_contacts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_key VARCHAR(255) NOT NULL,
  category ENUM('tech', 'hr') NOT NULL,
  company_name VARCHAR(255) NOT NULL,
  domain VARCHAR(255) NULL,
  email VARCHAR(255) NULL,
  first_name VARCHAR(100) NULL,
  last_name VARCHAR(100) NULL,
  position VARCHAR(255) NULL,
  department VARCHAR(50) NULL,
  confidence INT NULL,
  source VARCHAR(20) NOT NULL DEFAULT 'hunter',
  found_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_company_category (company_key, category)
) ENGINE=InnoDB;

-- File des candidatures préparées, à valider par l'utilisateur avant envoi.
CREATE TABLE IF NOT EXISTS pending_applications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  search_id INT NULL,
  offer_id VARCHAR(20) NOT NULL,
  offer_title VARCHAR(255) NOT NULL,
  company VARCHAR(255) NULL,
  offer_url VARCHAR(500) NULL,
  contact_email VARCHAR(255) NOT NULL,
  contact_name VARCHAR(200) NULL,
  contact_position VARCHAR(255) NULL,
  contact_source ENUM('offre', 'hunter') NOT NULL,
  contact_confidence INT NULL,
  subject VARCHAR(255) NOT NULL,
  body TEXT NOT NULL,
  status ENUM('pending', 'sent', 'dismissed', 'failed') NOT NULL DEFAULT 'pending',
  error VARCHAR(500) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  processed_at DATETIME NULL,
  UNIQUE KEY uniq_pending_user_offer (user_id, offer_id),
  KEY idx_pending_user_status (user_id, status),
  CONSTRAINT fk_pending_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_pending_search FOREIGN KEY (search_id) REFERENCES saved_searches(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Une recherche peut préparer des candidatures pour ses nouvelles offres.
ALTER TABLE saved_searches ADD COLUMN IF NOT EXISTS auto_apply TINYINT(1) NOT NULL DEFAULT 0;

-- Traçabilité du contact utilisé dans le suivi des candidatures.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS contact_name VARCHAR(200) NULL;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS contact_position VARCHAR(255) NULL;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS contact_source VARCHAR(20) NULL;
