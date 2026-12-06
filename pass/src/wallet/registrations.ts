// Apple Wallet device registrations (the PassKit web service's state): which devices hold which pass, and a per-pass
// "updated" tag that a balance change bumps. Kept in memory and persisted either to Lantern's durable store (onChange) or,
// without one, to a small JSON file so a restart does not forget them. Serials are opaque household ids and push tokens are Apple's; neither is ever logged.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// A pass sits on an iPhone and maybe a Watch; the oldest registrations beyond this go.
export const maxDevicesPerPass = 10;
const maxPasses = 5000;

export interface RegistrationState {
  devices: Record<string, Record<string, string>>;
  updated: Record<string, number>;
}
type State = RegistrationState;

export class Registrations {
  private state: State = { devices: {}, updated: {} };
  /** Durable mode: called on every change instead of writing the file. */
  onChange?: () => void;

  constructor(private readonly file?: string) {
    if (!file) return;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<State>;
      if (parsed && typeof parsed === "object") this.state = { devices: parsed.devices ?? {}, updated: parsed.updated ?? {} };
    } catch {
      // No file yet, or unreadable: start empty.
    }
  }

  export(): RegistrationState {
    return this.state;
  }

  import(value: Partial<RegistrationState> | undefined): void {
    this.state = { devices: value?.devices ?? {}, updated: value?.updated ?? {} };
  }

  private save(): void {
    if (this.onChange) { this.onChange(); return; }
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.tmp`;
      writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 });
      renameSync(temp, this.file);
    } catch {
      // Best effort: the in-memory state still works.
    }
  }

  /** True when this device was not yet registered for the serial. */
  register(serial: string, deviceId: string, pushToken: string): boolean {
    const devices = (this.state.devices[serial] ??= {});
    const isNew = !(deviceId in devices);
    delete devices[deviceId];
    devices[deviceId] = pushToken;
    const ids = Object.keys(devices);
    for (const old of ids.slice(0, Math.max(0, ids.length - maxDevicesPerPass))) delete devices[old];
    const serials = Object.keys(this.state.devices);
    for (const old of serials.slice(0, Math.max(0, serials.length - maxPasses))) delete this.state.devices[old];
    this.save();
    return isNew;
  }

  unregister(serial: string, deviceId: string): void {
    const devices = this.state.devices[serial];
    if (!devices || !(deviceId in devices)) return;
    delete devices[deviceId];
    if (!Object.keys(devices).length) delete this.state.devices[serial];
    this.save();
  }

  devices(serial: string): { deviceId: string; pushToken: string }[] {
    return Object.entries(this.state.devices[serial] ?? {}).map(([deviceId, pushToken]) => ({ deviceId, pushToken }));
  }

  /** The passes a device holds that changed after `after` (ms), or all of them without it. */
  changedFor(deviceId: string, after: number | undefined, fallback: number): { serials: string[]; lastUpdated: number } | undefined {
    const serials: string[] = [];
    let lastUpdated = 0;
    for (const [serial, devices] of Object.entries(this.state.devices)) {
      if (!(deviceId in devices)) continue;
      const tag = this.updatedAt(serial, fallback);
      if (after !== undefined && tag <= after) continue;
      serials.push(serial);
      lastUpdated = Math.max(lastUpdated, tag);
    }
    return serials.length ? { serials: serials.sort().slice(0, 200), lastUpdated } : undefined;
  }

  /** When the pass last changed (ms, whole seconds so Last-Modified round-trips). */
  updatedAt(serial: string, fallback: number): number {
    // A deployment can change the layout without touching the ledger or registrations.
    return Math.max(this.state.updated[serial] ?? 0, fallback);
  }

  /** Mark a pass changed now, strictly later than before so Wallet always sees the change. */
  touch(serial: string, now: number, fallback: number): number {
    const previous = this.updatedAt(serial, fallback);
    const tag = Math.max(Math.ceil(now / 1000) * 1000, previous + 1000);
    this.state.updated[serial] = tag;
    this.save();
    return tag;
  }
}
