import { env } from '../src/config/env';
import { runMigrations } from '../src/db/migrate';

runMigrations({ createDatabase: true })
  .then((count) => {
    console.log(
      count === 0
        ? 'Base à jour, aucune migration à appliquer.'
        : `${count} migration(s) appliquée(s) sur « ${env.db.database} ».`,
    );
    process.exit(0);
  })
  .catch((err) => {
    console.error('Échec de la migration :', err);
    process.exit(1);
  });
