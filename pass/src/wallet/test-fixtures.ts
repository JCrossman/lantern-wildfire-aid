// Throwaway signing fixtures for tests ONLY: a self-made CA standing in for Apple's WWDR certificate and a leaf certificate
// for a made-up pass type. Nothing here is, or imitates, a real credential, and passing a test with them is NOT a device
// install: only a pass signed with the operator's real Lantern certificate and added on a phone is.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const fixturePassTypeId = "pass.test.lantern.fixture";
export const fixtureTeamId = "ABCDE12345";

export const opensslAvailable = (() => {
  try {
    execFileSync("openssl", ["version"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
})();

export interface Fixtures {
  dir: string;
  passTypeId: string;
  teamId: string;
  certPem: string;
  keyPem: string;
  wwdrPem: string;
  /** An unrelated RSA key: the wrong key for the certificate, and the Google service account's key. */
  otherKeyPem: string;
  googleServiceAccount: string;
  cleanup(): void;
}

export function makeFixtures(): Fixtures {
  const dir = mkdtempSync(join(tmpdir(), "lantern-wallet-fixture-"));
  const run = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-subj", "/CN=Throwaway Fixture WWDR", "-days", "30",
    "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign");
  run("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "leaf.key", "-out", "leaf.csr", "-subj", `/UID=${fixturePassTypeId}/CN=Throwaway Fixture Pass/OU=${fixtureTeamId}/O=Throwaway`);
  run("x509", "-req", "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "leaf.pem", "-days", "30");
  run("genrsa", "-out", "other.key", "2048");
  const read = (name: string) => readFileSync(join(dir, name), "utf8");
  const otherKeyPem = read("other.key");
  return {
    dir,
    passTypeId: fixturePassTypeId,
    teamId: fixtureTeamId,
    certPem: read("leaf.pem"),
    keyPem: read("leaf.key"),
    wwdrPem: read("ca.pem"),
    otherKeyPem,
    googleServiceAccount: JSON.stringify({
      type: "service_account",
      client_email: "lantern-fixture@lantern-fixture.iam.gserviceaccount.com",
      private_key: otherKeyPem,
      private_key_id: randomBytes(20).toString("hex"),
    }),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Read the files of a stored (uncompressed) zip. */
export function unzip(buffer: Buffer): Record<string, Buffer> {
  const files: Record<string, Buffer> = {};
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const size = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString("ascii", offset + 30, offset + 30 + nameLength);
    const start = offset + 30 + nameLength + extraLength;
    files[name] = buffer.subarray(start, start + size);
    offset = start + size;
  }
  return files;
}
