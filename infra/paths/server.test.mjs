import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { test } from "node:test";
import { promisify } from "node:util";
import { createGate } from "../../app/server/gate.ts";

const exec = promisify(execFile);
const token = "paths-test-access-token";
const key = "paths-test-signing-key-0123456789abcdef";
const hub = "https://hub.example.test";
const origin = "https://paths.example.test";
const serviceSecret = "paths-test-service-secret";
const index = "<!doctype html><title>Paths fixture</title>";
const script = "console.log('Paths fixture');";
const docker = process.env.PATHS_TEST_DOCKER === "1";

test("packaged Paths runtime", { timeout: 180_000 }, async (t) => {
  const context = await mkdtemp(join(tmpdir(), "lantern-paths-test-"));
  let child;
  let container;
  let image;
  t.after(async () => {
    try {
      if (container) await exec("docker", ["stop", "--time", "5", container]);
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill("SIGTERM");
        await exited;
      }
      if (image) await exec("docker", ["image", "rm", image]);
    } finally {
      await rm(context, { recursive: true, force: true });
    }
  });
  await mkdir(join(context, "assets"));
  await Promise.all([
    writeFile(join(context, "index.html"), index),
    writeFile(join(context, "assets", "fixture.js"), script),
    copyFile(new URL("./server.ts", import.meta.url), join(context, "server.ts")),
    copyFile(new URL("../../app/server/gate.ts", import.meta.url), join(context, "gate.ts")),
    copyFile(new URL("../templates/Dockerfile.paths", import.meta.url), join(context, "Dockerfile")),
  ]);

  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  const env = {
    NODE_ENV: "production",
    LANTERN_ACCESS_TOKEN: token,
    LANTERN_GATE_KEY: key,
    LANTERN_GATE_HUB: hub,
    LANTERN_GATE_ORIGINS: `${hub},${origin}`,
    SERVICE_SECRET: serviceSecret,
  };
  let logs = "";
  if (docker) {
    image = `lantern-paths-test:${process.pid}-${port}`;
    await exec("docker", ["build", "--quiet", "--tag", image, context], { timeout: 120_000 });
    const { stdout } = await exec("docker", [
      "run", "--detach", "--rm", "--publish", `127.0.0.1:${port}:8080`,
      ...Object.entries(env).flatMap(([name, value]) => ["--env", `${name}=${value}`]), image,
    ]);
    container = stdout.trim();
  } else {
    child = spawn(process.execPath, [join(context, "server.ts")], {
      env: { ...env, PORT: String(port), PATHS_ROOT: context },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => { logs += chunk; });
    child.stderr.on("data", (chunk) => { logs += chunk; });
    child.on("error", (error) => { logs += error.stack; });
  }

  function get(path, { method = "GET", headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = request({
        host: "127.0.0.1", port, path, method,
        headers: { Host: new URL(origin).host, "X-Forwarded-Proto": "https", ...headers },
        timeout: 2_000,
      }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { text += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
        res.on("error", reject);
      });
      req.on("error", reject);
      req.on("timeout", () => req.destroy(new Error("Paths request timed out")));
      req.end(body);
    });
  }
  const login = (value, address = "198.51.100.1") => get("/__lantern/access", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Forwarded-For": address },
    body: new URLSearchParams({ token: value, return: `${origin}/` }).toString(),
  });

  for (let attempt = 0; ; attempt++) {
    try {
      assert.equal((await get("/healthz")).status, 200);
      break;
    } catch (error) {
      if (attempt >= 100 || child?.exitCode != null) {
        throw new Error(`Paths did not become ready: ${logs}`, { cause: error });
      }
      await setTimeout(50);
    }
  }

  await t.test("keeps health public but gates pages and assets", async () => {
    const health = await get("/healthz");
    assert.deepEqual(JSON.parse(health.text), { ok: true, service: "lantern-paths" });
    const page = await get("/");
    assert.equal(page.status, 200);
    assert.match(page.text, /Access required/);
    assert.ok(page.text.includes(hub));
    assert.ok(!page.text.includes(index));
    assert.equal(page.headers["cache-control"], "no-store");
    assert.equal((await get("/assets/fixture.js")).status, 401);
    assert.equal((await get("/api/example")).status, 401);
  });

  await t.test("serves only the directory and assets after sign-in", async () => {
    assert.equal((await login("wrong")).status, 401);
    const signedIn = await login(`  ${token.toUpperCase()}  `);
    assert.equal(signedIn.status, 303);
    assert.equal(signedIn.headers.location, `${origin}/`);
    const cookie = signedIn.headers["set-cookie"][0];
    assert.match(cookie, /HttpOnly; SameSite=Lax; Secure/);
    const headers = { Cookie: cookie.split(";")[0] };
    for (const path of ["/", "/index.html"]) {
      const page = await get(path, { headers });
      assert.equal(page.status, 200);
      assert.equal(page.text, index);
      assert.equal(page.headers["cache-control"], "no-cache");
      assert.equal(page.headers["x-content-type-options"], "nosniff");
      assert.equal(page.headers["x-frame-options"], "DENY");
      assert.equal(page.headers["strict-transport-security"], "max-age=31536000");
    }
    const asset = await get("/assets/fixture.js", { headers });
    assert.equal(asset.status, 200);
    assert.equal(asset.text, script);
    assert.equal(asset.headers["content-type"], "text/javascript; charset=utf-8");
    assert.equal(asset.headers["cache-control"], "public, max-age=31536000, immutable");
    const head = await get("/assets/fixture.js", { method: "HEAD", headers });
    assert.equal(head.status, 200);
    assert.equal(head.text, "");
    assert.equal(Number(head.headers["content-length"]), Buffer.byteLength(script));
    for (const path of ["/api/example", "/missing", "/assets/missing.js", "/server.ts", "/gate.ts",
      "/assets/../index.html", "/assets/%2e%2e/index.html", "/assets/%2fetc/passwd",
      "/assets/%00", "/assets/%zz", "/assets/foo%5cbar"]) {
      assert.equal((await get(path, { headers })).status, 404, path);
    }
    const post = await get("/", { method: "POST", headers });
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, "GET, HEAD");
  });

  await t.test("retains hub grants and rejects invalid grants", async () => {
    const gate = createGate({ token, key, hub, origins: [hub, origin] });
    const grant = gate.issueGrant(origin);
    const accepted = await get(`/?view=directory&lantern_access=${grant}`);
    assert.equal(accepted.status, 303);
    assert.equal(accepted.headers.location, "/?view=directory");
    const headers = { Cookie: accepted.headers["set-cookie"][0].split(";")[0] };
    assert.equal((await get("/", { headers })).text, index);
    for (const invalid of [grant + "x", gate.issueGrant(hub), gate.issueGrant(origin, -1)]) {
      const refused = await get(`/?lantern_access=${invalid}`);
      assert.equal(refused.headers["set-cookie"], undefined);
      assert.match(refused.text, /link has expired/);
      assert.ok(!refused.text.includes(index));
    }
  });

  await t.test("retains the configured service bypass and proxy-address failure limit", async () => {
    assert.equal((await get("/assets/fixture.js", { headers: { "X-Lantern-Service-Secret": "wrong" } })).status, 401);
    assert.equal((await get("/", { headers: { "X-Lantern-Service-Secret": serviceSecret } })).text, index);
    for (let i = 0; i < 10; i++) {
      assert.equal((await login("wrong", `203.0.113.${i}, 198.51.100.2`)).status, 401);
    }
    const limited = await login("wrong", "203.0.113.99, 198.51.100.2");
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers["retry-after"]) > 0);
    assert.equal((await login(token, "198.51.100.3")).status, 303);
  });

  await t.test("refuses production startup without valid gate settings", () => {
    for (const invalid of [
      { LANTERN_ACCESS_TOKEN: "" }, { LANTERN_GATE_KEY: "" }, { LANTERN_GATE_KEY: "short" },
    ]) {
      const result = spawnSync(process.execPath, [join(context, "server.ts")], {
        env: { ...env, ...invalid, PORT: String(port), PATHS_ROOT: context },
        encoding: "utf8", timeout: 5_000,
      });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /LANTERN_(ACCESS_TOKEN|GATE_KEY).*must/);
    }
  });
});
