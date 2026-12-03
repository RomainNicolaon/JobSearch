import type { RowDataPacket } from 'mysql2';
import 'express-session';

declare module 'express-session' {
  interface SessionData {
    userId?: number;
    csrfToken?: string;
    flash?: { type: 'success' | 'error'; message: string };
  }
}

/** Erreur métier destinée à être affichée à l'utilisateur. */
export class AppError extends Error {}

export interface UserRow extends RowDataPacket {
  id: number;
  email: string;
  password_hash: string;
  name: string;
  cv_path: string | null;
  cv_filename: string | null;
  cover_letter_template: string | null;
  spontaneous_letter_template: string | null;
  gender: 'M' | 'F' | null;
  /** Boîte d'envoi personnelle (mot de passe chiffré, voir userMailbox.ts). */
  smtp_email: string | null;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: number | null;
  smtp_user: string | null;
  smtp_pass_enc: string | null;
  is_admin: number;
  created_at: Date;
}

export interface SavedSearchRow extends RowDataPacket {
  id: number;
  user_id: number;
  label: string;
  keywords: string | null;
  contract_type: string | null;
  experience: string | null;
  salary_min: number | null;
  location: string | null;
  alerts_enabled: number;
  email_alerts: number;
  auto_apply: number;
  criteria: string | null;
  last_run_at: Date | null;
  created_at: Date;
}

export type ApplicationStatus = 'envoyee' | 'relancee' | 'entretien' | 'refusee' | 'acceptee';

export interface ApplicationRow extends RowDataPacket {
  id: number;
  user_id: number;
  offer_id: string;
  offer_title: string;
  company: string | null;
  offer_url: string | null;
  contact_email: string | null;
  contact_name: string | null;
  contact_position: string | null;
  contact_source: string | null;
  method: 'email_auto' | 'manual';
  status: ApplicationStatus;
  notes: string | null;
  applied_at: Date;
  updated_at: Date;
}

export interface NotificationRow extends RowDataPacket {
  id: number;
  user_id: number;
  type: string;
  title: string;
  body: string | null;
  offer_id: string | null;
  url: string | null;
  is_read: number;
  created_at: Date;
}

export type PendingStatus = 'pending' | 'sent' | 'dismissed' | 'failed';

export interface PendingApplicationRow extends RowDataPacket {
  id: number;
  user_id: number;
  search_id: number | null;
  offer_id: string;
  offer_title: string;
  company: string | null;
  offer_url: string | null;
  contact_email: string;
  contact_name: string | null;
  contact_position: string | null;
  contact_source: string;
  contact_confidence: number | null;
  subject: string;
  body: string;
  status: PendingStatus;
  error: string | null;
  created_at: Date;
  processed_at: Date | null;
}

/** Offre renvoyée par l'API France Travail (champs utilisés). */
export interface FtOffer {
  id: string;
  intitule: string;
  romeCode?: string;
  codeNAF?: string;
  secteurActiviteLibelle?: string;
  /** Candidature spontanée (prospection) : pas d'offre, entreprise identifiée par son SIREN. */
  spontaneous?: boolean;
  siren?: string;
  description?: string;
  dateCreation?: string;
  entreprise?: { nom?: string; url?: string };
  lieuTravail?: { libelle?: string; codePostal?: string };
  typeContrat?: string;
  typeContratLibelle?: string;
  experienceLibelle?: string;
  salaire?: { libelle?: string; commentaire?: string };
  contact?: { nom?: string; courriel?: string; urlPostulation?: string };
  origineOffre?: { urlOrigine?: string };
}
