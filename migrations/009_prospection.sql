-- 009 — Prospection d'entreprises sans offre (candidatures spontanées).

-- Entreprises choisies pour une candidature spontanée, préparées en tâche de fond.
CREATE TABLE IF NOT EXISTS prospect_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  siren CHAR(9) NOT NULL,
  company_name VARCHAR(255) NOT NULL,
  postal_code VARCHAR(10) NULL,
  poste VARCHAR(150) NOT NULL,
  status ENUM('todo', 'queued', 'no_contact', 'error') NOT NULL DEFAULT 'todo',
  error VARCHAR(500) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  processed_at DATETIME NULL,
  UNIQUE KEY uniq_prospect_user_siren (user_id, siren),
  KEY idx_prospect_status (status),
  CONSTRAINT fk_prospect_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Lettre dédiée aux candidatures spontanées.
ALTER TABLE users ADD COLUMN IF NOT EXISTS spontaneous_letter_template TEXT NULL;
