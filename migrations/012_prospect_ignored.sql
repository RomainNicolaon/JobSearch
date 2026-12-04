-- 012 — Entreprises ignorées dans la liste de prospection.
ALTER TABLE prospect_requests
  MODIFY status ENUM('todo', 'queued', 'no_contact', 'error', 'ignored') NOT NULL DEFAULT 'todo';
