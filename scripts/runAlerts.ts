import { runAlerts } from '../src/services/alertService';

runAlerts()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Exécution des alertes en échec :', err);
    process.exit(1);
  });
