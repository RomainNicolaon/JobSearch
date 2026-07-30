CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  name VARCHAR(100) NOT NULL,
  cv_path VARCHAR(500) NULL,
  cv_filename VARCHAR(255) NULL,
  cover_letter_template TEXT NULL,
  is_admin TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- Ajoute is_admin si la table users existait déjà sans cette colonne (idempotent, MySQL + MariaDB)
SET @has_is_admin := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'is_admin');
SET @ddl_is_admin := IF(@has_is_admin = 0,
  'ALTER TABLE users ADD COLUMN is_admin TINYINT(1) NOT NULL DEFAULT 0',
  'DO 0');
PREPARE stmt_is_admin FROM @ddl_is_admin;
EXECUTE stmt_is_admin;
DEALLOCATE PREPARE stmt_is_admin;

CREATE TABLE IF NOT EXISTS saved_searches (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  label VARCHAR(100) NOT NULL,
  keywords VARCHAR(255) NULL,
  contract_type VARCHAR(10) NULL,
  experience VARCHAR(2) NULL,
  salary_min INT NULL,
  location VARCHAR(100) NULL,
  alerts_enabled TINYINT(1) NOT NULL DEFAULT 1,
  email_alerts TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_searches_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS applications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  offer_id VARCHAR(20) NOT NULL,
  offer_title VARCHAR(255) NOT NULL,
  company VARCHAR(255) NULL,
  offer_url VARCHAR(500) NULL,
  contact_email VARCHAR(255) NULL,
  method ENUM('email_auto', 'manual') NOT NULL,
  status ENUM('envoyee', 'relancee', 'entretien', 'refusee', 'acceptee') NOT NULL DEFAULT 'envoyee',
  notes TEXT NULL,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_user_offer (user_id, offer_id),
  CONSTRAINT fk_applications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS notifications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  type VARCHAR(30) NOT NULL DEFAULT 'offer_alert',
  title VARCHAR(255) NOT NULL,
  body TEXT NULL,
  offer_id VARCHAR(20) NULL,
  url VARCHAR(500) NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_notifications_user_read (user_id, is_read),
  CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS alerted_offers (
  search_id INT NOT NULL,
  offer_id VARCHAR(20) NOT NULL,
  alerted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (search_id, offer_id),
  CONSTRAINT fk_alerted_search FOREIGN KEY (search_id) REFERENCES saved_searches(id) ON DELETE CASCADE
) ENGINE=InnoDB;
