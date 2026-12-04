import express, { type NextFunction, type Request, type Response } from 'express';
import session from 'express-session';
import MySQLStoreFactory from 'express-mysql-session';
import path from 'path';
import type { RowDataPacket } from 'mysql2';
import { pool } from './config/db';
import { assertProductionConfig, env } from './config/env';
import { runMigrations } from './db/migrate';
import { loadLocals, requireAdmin, requireAuth } from './middleware/auth';
import { csrfLocals, csrfProtection } from './middleware/security';
import adminRoutes from './routes/admin';
import applicationsRoutes from './routes/applications';
import authRoutes from './routes/auth';
import notificationsRoutes from './routes/notifications';
import offersRoutes from './routes/offers';
import profileRoutes from './routes/profile';
import prospectsRoutes from './routes/prospects';
import queueRoutes from './routes/queue';
import searchesRoutes from './routes/searches';
import suggestRoutes from './routes/suggest';
import { wantsJson } from './utils';

assertProductionConfig();

const app = express();

// Derrière Apache/Passenger (o2switch) : req.ip et req.secure viennent du proxy.
app.set('trust proxy', 1);

app.set('view engine', 'ejs');
app.set('views', path.join(process.cwd(), 'views'));

app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(process.cwd(), 'public')));
app.use('/vendor/notyf', express.static(path.join(process.cwd(), 'node_modules', 'notyf')));
app.use('/vendor/pdfjs', express.static(path.join(process.cwd(), 'node_modules', 'pdfjs-dist', 'build')));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const MySQLStore = MySQLStoreFactory(session as any);
const sessionStore = new MySQLStore({
  host: env.db.host,
  port: env.db.port,
  user: env.db.user,
  password: env.db.password,
  database: env.db.database,
  createDatabaseTable: true,
});

app.use(
  session({
    secret: env.sessionSecret,
    store: sessionStore as unknown as session.Store,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.isProd,
      maxAge: 1000 * 60 * 60 * 24 * 14, // 14 jours
    },
  }),
);

app.use(csrfLocals);
app.use(csrfProtection);
app.use(loadLocals);

app.get('/', async (req, res) => {
  if (!req.session.userId) {
    return res.render('index', { title: 'Accueil', stats: null });
  }
  const uid = req.session.userId;
  const [appCounts] = await pool.query<RowDataPacket[]>(
    'SELECT COUNT(*) AS c FROM applications WHERE user_id = ?',
    [uid],
  );
  const [searchCounts] = await pool.query<RowDataPacket[]>(
    'SELECT COUNT(*) AS c FROM saved_searches WHERE user_id = ?',
    [uid],
  );
  res.render('index', {
    title: 'Accueil',
    stats: { applications: appCounts[0].c as number, searches: searchCounts[0].c as number },
  });
});

app.use('/', authRoutes);
app.use('/profile', requireAuth, profileRoutes);
app.use('/offers', requireAuth, offersRoutes);
app.use('/applications', requireAuth, applicationsRoutes);
app.use('/searches', requireAuth, searchesRoutes);
app.use('/notifications', requireAuth, notificationsRoutes);
app.use('/queue', requireAuth, queueRoutes);
app.use('/prospects', requireAuth, prospectsRoutes);
app.use('/api/suggest', requireAuth, suggestRoutes);
app.use('/admin', requireAuth, requireAdmin, adminRoutes);

app.use((_req, res) => {
  res.status(404).render('error', { title: 'Introuvable', message: 'Cette page n\'existe pas.' });
});

app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  if (wantsJson(req)) {
    res.status(500).json({ ok: false, message: 'Une erreur interne est survenue. Réessayez plus tard.' });
    return;
  }
  res.status(500).render('error', { title: 'Erreur', message: 'Une erreur interne est survenue. Réessayez plus tard.' });
});

// Vérifie la connexion MySQL avant d'accepter des requêtes,
// pour échouer immédiatement avec un message clair.
async function start(): Promise<void> {
  try {
    const conn = await pool.getConnection();
    conn.release();
  } catch (err) {
    const code = (err as { code?: string }).code ?? '';
    console.error(`\nImpossible de se connecter à MySQL (${env.db.host}:${env.db.port}) — ${code || err}`);
    if (code === 'ETIMEDOUT' || code === 'EHOSTUNREACH') {
      console.error(
        [
          'Le serveur ne répond pas. Si votre base est hébergée (o2switch…) :',
          '  1. Ouvrez cPanel → « MySQL distant » (Remote MySQL)',
          '  2. Ajoutez votre IP publique actuelle dans la liste des hôtes autorisés',
          '  3. Relancez le serveur',
          'Sinon, vérifiez DB_HOST/DB_PORT dans .env ou démarrez votre MySQL local.',
        ].join('\n'),
      );
    } else if (code === 'ECONNREFUSED') {
      console.error('Connexion refusée : MySQL est-il démarré ? Vérifiez DB_HOST/DB_PORT dans .env.');
    } else if (code === 'ER_ACCESS_DENIED_ERROR') {
      console.error('Identifiants refusés : vérifiez DB_USER/DB_PASSWORD dans .env.');
    }
    process.exit(1);
  }

  // Applique les migrations en attente : le déploiement FTP ne peut pas lancer de commande.
  try {
    const count = await runMigrations({ log: (m) => console.log(`[migrations] ${m}`) });
    if (count > 0) console.log(`[migrations] ${count} migration(s) appliquée(s).`);
  } catch (err) {
    console.error('[migrations] échec, démarrage annulé :', err);
    process.exit(1);
  }

  app.listen(env.port, () => {
    console.log(`JobSearch démarré sur ${env.baseUrl}`);
  });
}

start();
