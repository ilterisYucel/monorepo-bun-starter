// Manevra snapshot parity testi — SPEC MANEVRA-KATALOG-ESLEME (AK-1.1/1.2/1.7/1.8/1.9/1.10,
// AK-2.1/2.5/2.6/2.7, AK-3.3/3.4). Referans katalog (repo-dışı) tablolarının
// yapısal sözleşmesini sabitler; her adım komutu cihaz config'inde çözümlenir.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { maneuverRecordSchema, operationRecordSchema } from "@gd-monorepo/shared-types";

const ROOT = join(__dirname, "../../../..");
const SNAPSHOT = join(ROOT, "configs/maneuvers");

const readJson = (p: string) => JSON.parse(readFileSync(p, "utf-8"));

const containerManeuvers = readJson(join(SNAPSHOT, "container/maneuvers.json")).maneuvers as Array<Record<string, any>>;
const siteManeuvers = readJson(join(SNAPSHOT, "site/maneuvers.json")).maneuvers as Array<Record<string, any>>;
const siteOperations = [
  ...readJson(join(SNAPSHOT, "site/operations.json")).operations,
  ...readJson(join(SNAPSHOT, "site/demo-operations.json")).operations,
] as Array<Record<string, any>>;

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return p.endsWith(".json") ? [p] : [];
  });
}

const deviceConfigs = new Map<string, any>();
const deviceTypes = new Set<string>();
for (const p of [...walk(join(ROOT, "configs")), ...walk(join(ROOT, "deployment/test-stack/stack"))]) {
  if (p.includes("/maneuvers/")) continue;
  try {
    const d = readJson(p);
    if (typeof d?.deviceId === "string") deviceConfigs.set(d.deviceId, d);
    if (typeof d?.type === "string") deviceTypes.add(d.type);
  } catch {
    // cihaz config değil
  }
}

const byName = (rows: Array<Record<string, any>>) => new Map(rows.map((r) => [r.name, r]));
const containerByName = byName(containerManeuvers);
const siteByName = byName(siteManeuvers);
const operationByName = byName(siteOperations);

const commandsOf = (m: Record<string, any>) => m.steps.map((s: any) => s.command).filter(Boolean);

describe("manevra snapshot — konteyner kataloğu", () => {
  it("şemaya uyar ve adlar benzersizdir", () => {
    expect(containerByName.size).toBe(containerManeuvers.length);
    for (const m of containerManeuvers) {
      expect(maneuverRecordSchema.safeParse(m).success, m.name).toBe(true);
    }
  });

  it("her adımın komutu cihaz config'inde tanımlıdır (FR-1.2)", () => {
    for (const m of containerManeuvers) {
      for (const step of m.steps) {
        const ids: string[] = step.deviceIds ?? (step.deviceId ? [step.deviceId] : []);
        for (const id of ids) {
          const cfg = deviceConfigs.get(id);
          expect(cfg, `${m.name}: cihaz yok ${id}`).toBeDefined();
          if (step.command) expect(cfg.commands?.[step.command], `${m.name}: ${id}.${step.command}`).toBeDefined();
          for (const t of step.telemetries ?? []) {
            expect(
              (cfg.telemetry ?? []).some((x: any) => x.name === t.name),
              `${m.name}: ${id} telemetrisi ${t.name}`,
            ).toBe(true);
          }
        }
        for (const type of step.deviceTypes ?? []) expect(deviceTypes.has(type), `${m.name}: tip ${type}`).toBe(true);
      }
    }
  });

  it("FL-01: start → Normal bekle → close sırası (C9)", () => {
    expect(commandsOf(containerByName.get("fl01_start"))).toEqual([
      "close",
      "on",
      "start",
      "wait_normal",
      "close_contactors",
    ]);
  });

  it("FL-10: enter rack bayrakları + manual bekle, exit manual kullanır (K11)", () => {
    const enter = containerByName.get("fl10_maintenance_enter");
    const exit = containerByName.get("fl10_maintenance_exit");
    expect(commandsOf(enter)).toEqual(["open_contactors", "open", "enter_manual", "wait_manual"]);
    const rackStep = enter.steps.find((s: any) => s.telemetries);
    expect(rackStep.telemetries.map((t: any) => t.name)).toEqual(["Manual Racks 1-16", "Manual Racks 17-32"]);
    expect(commandsOf(exit)).toEqual(["exit_manual", "close", "close_contactors"]);
  });

  it("FL-12: HVAC force_standby + BSC emergency", () => {
    const m = containerByName.get("fl12_fss");
    expect(m.steps.filter((s: any) => s.command === "force_standby")).toHaveLength(8);
    expect(commandsOf(m).at(-1)).toBe("emergency");
  });

  it("FL-09 comm_loss ve kalibrasyon manevrası konteynerde YOK", () => {
    expect(containerByName.has("fl09_comm_loss")).toBe(false);
    expect(containerByName.has("fl04_calibration")).toBe(false);
  });

  it("C8: bsc_recovery sırası", () => {
    expect(commandsOf(containerByName.get("bsc_recovery"))).toEqual([
      "stop",
      "start",
      "wait_normal",
      "event_clear",
      "close_contactors",
    ]);
  });

  it("SANAL kalibrasyon DC komutu (K12)", () => {
    expect(commandsOf(containerByName.get("dc_calibration_request"))).toEqual(["calibration_request"]);
    const dc = deviceConfigs.get("DC-1");
    expect(dc.commands?.calibration_request).toBeDefined();
  });
});

describe("manevra snapshot — site kataloğu", () => {
  it("şemaya uyar (manevra + operasyon)", () => {
    for (const m of siteManeuvers) expect(maneuverRecordSchema.safeParse(m).success, m.name).toBe(true);
    for (const o of siteOperations) expect(operationRecordSchema.safeParse(o).success, o.name).toBe(true);
  });

  it("FL-01 startup: S01 → S16 → S19", () => {
    expect(commandsOf(siteByName.get("fl01_startup"))).toEqual(["set_command_source", "start", "standby"]);
  });

  it("FL-01 shutdown: S06=0 → S17; FL-03 idle: S06=0 → S19", () => {
    expect(commandsOf(siteByName.get("fl01_shutdown"))).toEqual(["set_power_zero", "stop"]);
    expect(commandsOf(siteByName.get("fl03_idle"))).toEqual(["set_power_zero", "standby"]);
  });

  it("FL-04/05/11/06 operasyon olarak vardır (AK-2.5/2.6/2.7)", () => {
    expect(operationByName.has("fl04_calibration")).toBe(true);
    expect(operationByName.has("fl05_emergency_stop")).toBe(true);
    expect(operationByName.has("maintenance_enter")).toBe(true);
    expect(operationByName.has("maintenance_exit")).toBe(true);
    expect(operationByName.has("fl06_recovery")).toBe(true);
  });

  it("operasyon uzak adımları konteyner kataloğunda çözümlenir (AK-3.4)", () => {
    for (const op of siteOperations) {
      for (const step of [...op.steps, ...(op.rollback ?? [])]) {
        if (step.system) expect(containerByName.has(step.maneuver), `${op.name}: ${step.maneuver}`).toBe(true);
        else if (step.maneuver) expect(siteByName.has(step.maneuver), `${op.name}: ${step.maneuver}`).toBe(true);
      }
    }
  });

  it("estop ve bakım RMU komutlarını içerir (K13)", () => {
    const estop = operationByName.get("fl05_emergency_stop");
    const localCommands = estop.steps.flatMap((s: any) => s.commands ?? []).map((c: any) => c.command);
    expect(localCommands).toContain("H04_open");
    expect(localCommands).toContain("H05_open");
    expect(localCommands).toContain("H04_earth_close");
    const enter = operationByName.get("maintenance_enter");
    expect(enter.steps.flatMap((s: any) => s.commands ?? []).map((c: any) => c.command)).toContain("H04_open");
  });

  it("FL-06 tek yol: S18 → PCS stop → BSC re-init (4 konteyner) → RMU ES aç → RMU kapat → S19", () => {
    const rec = operationByName.get("fl06_recovery");
    const shape = rec.steps.map((s: any) =>
      s.system ? `${s.system}:${s.maneuver}` : (s.commands ?? []).map((c: any) => c.command).join("+"),
    );
    expect(shape).toEqual([
      "fault_reset",
      "set_power_zero+stop",
      "container-1:bsc_recovery",
      "container-2:bsc_recovery",
      "container-3:bsc_recovery",
      "container-4:bsc_recovery",
      "H04_earth_open+H05_earth_open",
      "H04_close+H05_close",
      "standby",
    ]);
    // S18 ilk adım (fault'lı PCS'i Stop'a alır); PCS stop BSC re-init'ten ÖNCE
    // (DC kaybı fault döngüsünü kırar); standby EN SON.
    const resetIndex = shape.indexOf("fault_reset");
    const stopIndex = shape.indexOf("set_power_zero+stop");
    const bscIndex = shape.indexOf("container-1:bsc_recovery");
    expect(resetIndex).toBeLessThan(stopIndex);
    expect(stopIndex).toBeLessThan(bscIndex);
    expect(shape.indexOf("standby")).toBe(shape.length - 1);
  });
});

describe("manevra snapshot — kurallar ve kopya dizinler", () => {
  it("rules aksiyonları katalogda çözümlenir (AK-5.x)", () => {
    for (const [tier, catalog] of [
      ["site", new Set([...siteManeuvers.map((m) => m.name), ...siteOperations.map((o) => o.name)])],
      ["container", new Set(containerManeuvers.map((m) => m.name))],
    ] as const) {
      const p = join(ROOT, `deployment/test-stack/${tier}/rules/rules.json`);
      if (!existsSync(p)) continue;
      for (const rule of readJson(p).rules ?? []) {
        for (const action of rule.then ?? []) {
          if (action.action === "maneuver" || action.action === "operation") {
            expect(catalog.has(action.name), `${tier}/${rule.name}: ${action.name}`).toBe(true);
          }
        }
      }
    }
  });

  it("K4: deployment kopya dizinleri yoktur", () => {
    for (const tier of ["site", "container"]) {
      expect(existsSync(join(ROOT, `deployment/test-stack/${tier}/maneuvers`)), tier).toBe(false);
    }
  });
});
