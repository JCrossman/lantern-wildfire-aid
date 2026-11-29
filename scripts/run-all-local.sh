#!/usr/bin/env bash
set -euo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
for service in app pass pay; do
  [[ -f "$service/package-lock.json" ]] || { echo "Missing $service/package-lock.json; pull the service release first." >&2; exit 1; }
done
export APP_PORT="${APP_PORT:-4001}" PASS_PORT="${PASS_PORT:-4002}" PAY_PORT="${PAY_PORT:-4003}"
for port in "$APP_PORT" "$PASS_PORT" "$PAY_PORT"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is already in use. Stop that process or set APP_PORT, PASS_PORT and PAY_PORT." >&2; exit 1
  fi
done
if [[ "${SKIP_BUILD:-0}" != 1 ]]; then
  for service in app pass pay; do
    (cd "$service" && npm ci && npm run build --if-present)
  done
fi
exec node --input-type=module <<'JS'
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';

if (existsSync('.env')) process.loadEnvFile('.env');
const ports = { app: process.env.APP_PORT, pass: process.env.PASS_PORT, pay: process.env.PAY_PORT };
const env = { ...process.env, APP_URL: `http://localhost:${ports.app}`, PASS_URL: `http://localhost:${ports.pass}`,
  PAY_URL: `http://localhost:${ports.pay}`, SEED_DIR: resolve('story/data'),
  SERVICE_SECRET: process.env.SERVICE_SECRET || randomBytes(32).toString('hex') };
for (const name of ['COORDINATOR_PASSCODE', 'DESK_PASSCODE', 'MERCHANT_PASSCODE', 'GOV_PASSCODE']) {
  if (env[name]) continue;
  env[name] = randomBytes(12).toString('base64url');
  console.log(`${name} for this local run: ${env[name]}`);
}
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
for (const service of ['app','pass','pay']) {
  const child = spawn('npm', ['start'], { cwd: service, env: { ...env, PORT: ports[service] }, detached: true, stdio: 'inherit' });
  children.push(child);
  child.on('error', error => { console.error(`${service}:`, error.message); stop(1); });
  child.on('exit', (code, signal) => { if (!stopping) { console.error(`${service} stopped (${signal ?? code}).`); stop(code || 1); } });
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
JS
