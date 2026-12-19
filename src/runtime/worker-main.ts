/**
 * Worker process entry point (Dev/Test). Runs timers and service steps until SIGTERM/SIGINT,
 * then stops gracefully and closes the database pool. Metrics on http://127.0.0.1:$METRICS_PORT/metrics.
 *   npm run worker
 */
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { createPool } from '../db/pool.js';
import { SmtpMailer } from '../notify/mailer.js';
import { Notifier } from '../notify/notifier.js';
import { Escalator } from '../work/escalation.js';
import { OutOfOfficeService } from '../work/out-of-office.js';
import { AuditSealer } from '../audit/service.js';
import type { HandlerRegistry } from './backend.js';
import { PgExecutionBackend, PgExecutionWorker } from './pg-backend.js';
import { IntegrationGateway } from '../integration/gateway.js';
import { Keyring } from '../integration/secrets.js';
import { Scheduler } from '../integration/scheduler.js';
import { WorkerRunner, prometheusText } from './worker-runner.js';

/** Service handlers available in Dev/Test. Steps named `integration:<connector>.<operation>` go through the Integration Gateway. */
const handlers: HandlerRegistry = {
  'dev.echo': async (input) => ({ echoed: Object.keys(input) }),
};

const id = process.env.WORKER_ID ?? `${hostname()}-${process.pid}`;
const db = createPool();
const backend = new PgExecutionBackend(db);
const gateway = new IntegrationGateway(db, Keyring.fromEnv());
const runner = new WorkerRunner(new PgExecutionWorker(db, backend, handlers, { id, integration: gateway }), {
  onError: (err) => console.error(JSON.stringify({ level: 'error', worker: id, msg: (err as Error).message })),
});

// Scheduled integration: due schedules start workflows or call connectors.
const scheduler = new WorkerRunner(new Scheduler(db, backend, gateway), {
  idleMs: 5_000,
  onError: (err) => console.error(JSON.stringify({ level: 'error', worker: id, part: 'scheduler', msg: (err as Error).message })),
});

// Escalation on SLA breach.
const escalator = new WorkerRunner(new Escalator(db), {
  idleMs: 2_000,
  onError: (err) => console.error(JSON.stringify({ level: 'error', worker: id, part: 'escalator', msg: (err as Error).message })),
});

// Out of office: hand over work held by users who are away.
const outOfOffice = new WorkerRunner(new OutOfOfficeService(db), {
  idleMs: 5_000,
  onError: (err) => console.error(JSON.stringify({ level: 'error', worker: id, part: 'out-of-office', msg: (err as Error).message })),
});

// Audit hash chain: seal committed audit rows (AT-30).
const sealer = new WorkerRunner(new AuditSealer(db), {
  idleMs: 2_000,
  onError: (err) => console.error(JSON.stringify({ level: 'error', worker: id, part: 'audit-sealer', msg: (err as Error).message })),
});

// Notifications (Dev/Test: Mailpit). Set NOTIFY=off to run without e-mail.
const notifier =
  process.env.NOTIFY === 'off'
    ? null
    : new WorkerRunner(
        new Notifier(
          db,
          new SmtpMailer({
            host: process.env.SMTP_HOST ?? '127.0.0.1',
            port: Number(process.env.SMTP_PORT ?? 1025),
            from: process.env.MAIL_FROM ?? 'workflow-dev@example.test',
            insecure: process.env.SMTP_INSECURE !== 'false',
          }),
          { appUrl: process.env.APP_URL ?? 'http://localhost:5173' },
        ),
        { idleMs: 2_000, onError: (err) => console.error(JSON.stringify({ level: 'error', worker: id, part: 'notifier', msg: (err as Error).message })) },
      );

const metrics = createServer((req, res) => {
  if (req.url === '/metrics') {
    res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' }).end(prometheusText(runner.metrics, { worker: id }) + (notifier ? prometheusText(notifier.metrics, { worker: id, part: 'notifier' }).split('\n').filter((l) => !l.startsWith('#')).join('\n') : ''));
  } else if (req.url === '/health') {
    res.writeHead(runner.metrics.running ? 200 : 503).end(runner.metrics.running ? 'ok' : 'stopped');
  } else res.writeHead(404).end();
});
metrics.listen(Number(process.env.METRICS_PORT ?? 9464), '127.0.0.1');

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(JSON.stringify({ level: 'info', worker: id, msg: `${signal}: stopping` }));
  await Promise.all([runner.stop(), escalator.stop(), outOfOffice.stop(), scheduler.stop(), sealer.stop(), notifier?.stop()]);
  metrics.close();
  await db.end();
  console.log(JSON.stringify({ level: 'info', worker: id, msg: 'stopped', ...runner.metrics }));
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

runner.start();
escalator.start();
outOfOffice.start();
scheduler.start();
sealer.start();
notifier?.start();
console.log(JSON.stringify({ level: 'info', worker: id, msg: 'started' }));
