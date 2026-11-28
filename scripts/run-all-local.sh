#!/usr/bin/env bash
set -euo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
for service in app pass pay; do
  [[ -f "$service/package-lock.json" ]] || { echo "Missing $service/package-lock.json; pull the service release first." >&2; exit 1; }
done
for service in app pass pay; do
  (cd "$service" && npm ci && npm run build --if-present)
done
exec node --input-type=module <<'JS'
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';

if (existsSync('.env')) process.loadEnvFile('.env');
const env = { ...process.env, APP_URL: 'http://localhost:4001', PASS_URL: 'http://localhost:4002',
  PAY_URL: 'http://localhost:4003', SEED_DIR: resolve('story/data'),
  SERVICE_SECRET: process.env.SERVICE_SECRET || randomBytes(32).toString('hex') };
const children = [];
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  }
}
for (const [i, service] of ['app','pass','pay'].entries()) {
  const child = spawn('npm', ['start'], { cwd: service, env: { ...env, PORT: String(4001+i) }, detached: true, stdio: 'inherit' });
  children.push(child);
  child.on('error', error => { console.error(`${service}:`, error.message); stop(1); });
  child.on('exit', (code, signal) => { if (!stopping) { console.error(`${service} stopped (${signal ?? code}).`); stop(code || 1); } });
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
JS
