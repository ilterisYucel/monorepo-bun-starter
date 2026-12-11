#!/usr/bin/env bun
/**
 * maneuver-snapshot-check — kanonik manevra snapshot'ı ile deployment/cihaz
 * config'leri arasındaki sapmayı yakalar (SPEC MANEVRA-KATALOG-ESLEME K4/T-7).
 *
 * Kontroller:
 *  1. configs/maneuvers/{site,container} dosyaları var ve parse edilir.
 *  2. Manevra/operasyon adları kendi ad uzayında benzersiz.
 *  3. Her komut adımı: hedef cihaz config'i + komut adı çözümlenir.
 *  4. Her ham `telemetries` adımı: telemetri adı hedef config'te var.
 *  5. Operasyon uzak adımları (system) ve yerel manevra adımları çözümlenir.
 *  6. Rules dosyalarındaki maneuver/operation aksiyonları katalogda var.
 *  7. deployment/test-stack altındaki eski maneuvers kopya dizinleri YOK (K4).
 *
 * Kullanım: bun run maneuvers:check
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const SNAPSHOT = join(ROOT, "configs/maneuvers");
const errors = [];

const read = (p) => JSON.parse(readFileSync(p, "utf-8"));

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return p.endsWith(".json") ? [p] : [];
  });
}

// Cihaz config indeksi: deviceId → config (site + container + kanonik)
const devices = new Map();
const types = new Set();
for (const p of [
  ...walk(join(ROOT, "configs")),
  ...walk(join(ROOT, "deployment/test-stack/stack")),
]) {
  if (p.includes("/maneuvers/")) continue;
  try {
    const d = read(p);
    if (typeof d?.deviceId === "string") devices.set(d.deviceId, d);
    if (typeof d?.type === "string") types.add(d.type);
  } catch {
    // cihaz config değil — atla
  }
}

const files = {
  containerManeuvers: join(SNAPSHOT, "container/maneuvers.json"),
  siteManeuvers: join(SNAPSHOT, "site/maneuvers.json"),
  siteOperations: join(SNAPSHOT, "site/operations.json"),
  siteDemoOperations: join(SNAPSHOT, "site/demo-operations.json"),
};
for (const [k, p] of Object.entries(files)) {
  if (!existsSync(p)) errors.push(`eksik dosya: ${k} → ${p}`);
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}

const containerManeuvers = read(files.containerManeuvers).maneuvers ?? [];
const siteManeuvers = read(files.siteManeuvers).maneuvers ?? [];
const siteOperations = [
  ...(read(files.siteOperations).operations ?? []),
  ...(read(files.siteDemoOperations).operations ?? []),
];

const unique = (rows, kind) => {
  const seen = new Set();
  for (const r of rows) {
    if (seen.has(r.name)) errors.push(`${kind} adı mükerrer: ${r.name}`);
    seen.add(r.name);
  }
};

unique(containerManeuvers, "konteyner manevrası");
unique(siteManeuvers, "site manevrası");
unique(siteOperations, "site operasyonu");

function checkStep(step, where) {
  const ids = step.deviceIds ?? (step.deviceId ? [step.deviceId] : []);
  if (step.deviceTypes) {
    for (const t of step.deviceTypes) {
      if (!types.has(t)) errors.push(`${where}: bilinmeyen cihaz tipi "${t}"`);
    }
  }
  for (const id of ids) {
    const cfg = devices.get(id);
    if (!cfg) {
      errors.push(`${where}: cihaz config'i yok → ${id}`);
      continue;
    }
    if (step.command && !(cfg.commands ?? {})[step.command]) {
      errors.push(`${where}: ${id}.${step.command} komutu tanımsız`);
    }
    for (const t of step.telemetries ?? []) {
      const names = (cfg.telemetry ?? []).map((x) => x.name);
      if (!names.includes(t.name)) errors.push(`${where}: ${id} telemetrisi tanımsız → ${t.name}`);
    }
  }
}

const checkManeuver = (m, where) => {
  for (const [i, s] of (m.steps ?? []).entries()) checkStep(s, `${where}/${m.name}[${i}]`);
  for (const [i, s] of (m.rollbackSteps ?? []).entries()) checkStep(s, `${where}/${m.name}.rollback[${i}]`);
};

containerManeuvers.forEach((m) => checkManeuver(m, "container"));
siteManeuvers.forEach((m) => checkManeuver(m, "site"));

const siteManeuverNames = new Set(siteManeuvers.map((m) => m.name));
const containerManeuverNames = new Set(containerManeuvers.map((m) => m.name));
const remoteSystems = new Set(["container-1", "container-2", "container-3", "container-4"]);

for (const op of siteOperations) {
  const steps = [...(op.steps ?? []), ...(op.rollback ?? [])];
  for (const [i, s] of steps.entries()) {
    const where = `operation/${op.name}[${i}]`;
    if (s.commands) for (const c of s.commands) checkStep(c, where);
    if (s.system) {
      if (!remoteSystems.has(s.system)) errors.push(`${where}: bilinmeyen uzak sistem "${s.system}"`);
      if (!containerManeuverNames.has(s.maneuver)) errors.push(`${where}: konteyner manevrası yok → ${s.maneuver}`);
    } else if (s.maneuver && !siteManeuverNames.has(s.maneuver)) {
      errors.push(`${where}: site manevrası yok → ${s.maneuver}`);
    }
  }
}

// Rules → katalog referansları
for (const [tier, rulePath, catalog] of [
  ["site", join(ROOT, "deployment/test-stack/site/rules/rules.json"), { m: siteManeuverNames, o: new Set(siteOperations.map((x) => x.name)) }],
  ["container", join(ROOT, "deployment/test-stack/container/rules/rules.json"), { m: containerManeuverNames, o: new Set() }],
]) {
  if (!existsSync(rulePath)) continue;
  for (const r of read(rulePath).rules ?? []) {
    for (const a of r.then ?? []) {
      if (a.action === "maneuver" && !catalog.m.has(a.name)) errors.push(`${tier} kuralı ${r.name}: manevra yok → ${a.name}`);
      if (a.action === "operation" && !catalog.o.has(a.name)) errors.push(`${tier} kuralı ${r.name}: operasyon yok → ${a.name}`);
    }
  }
}

// K4 — eski kopya dizinler yasak
for (const tier of ["site", "container"]) {
  const dir = join(ROOT, `deployment/test-stack/${tier}/maneuvers`);
  if (existsSync(dir)) errors.push(`K4 ihlali: kopya dizin var → ${dir}`);
}

if (errors.length) {
  console.error(`maneuver-snapshot-check: ${errors.length} hata`);
  for (const e of errors) console.error("  -", e);
  process.exit(1);
}
console.log(
  `maneuver-snapshot-check: OK (${containerManeuvers.length} konteyner manevrası, ${siteManeuvers.length} site manevrası, ${siteOperations.length} operasyon)`,
);
