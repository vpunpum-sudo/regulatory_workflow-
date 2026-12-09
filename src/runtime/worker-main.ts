/**
 * Worker process entry point (Dev/Test). Runs timers and service steps until SIGTERM/SIGINT,
 * then stops gracefully and closes the database pool. Metrics on http://127.0.0.1:$METRICS_PORT/metrics.
 *   npm run worker
 */
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { createPool } from '../db/pool.js';
import type { HandlerRegistry } from './backend.js';
import { PgExecutionBackend, PgExecutionWorker } from './pg-backend.js';
import { WorkerRunner, prometheusText } from './worker-runner.js';

/** Service handlers available in Dev/Test. Real integrations arrive with the Integration Gateway (Phase 4). */
const handlers: HandlerRegistry = {
  'dev.echo': async (input) => ({ echoed: Object.keys(input) }),
};

const id = process.env.WORKER_ID ?? `${hostname()}-${process.pid}`;
const db = createPool();
const runner = new WorkerRunner(new PgExecutionWorker(db, new PgExecutionBackend(db), handlers, { id }), {
  onError: (err) => console.error(JSON.stringify({ level: 'error', worker: id, msg: (err as Error).message })),
});

const metrics = createServer((req, res) => {
  if (req.url === '/metrics') {
    res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' }).end(prometheusText(runner.metrics, { worker: id }));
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
  await runner.stop();
  metrics.close();
  await db.end();
  console.log(JSON.stringify({ level: 'info', worker: id, msg: 'stopped', ...runner.metrics }));
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

runner.start();
console.log(JSON.stringify({ level: 'info', worker: id, msg: 'started' }));
