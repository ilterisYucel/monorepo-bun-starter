// Kabul testi donanımı — SİMÜLATÖR SAHA KATMANI (UC-1..UC-6) test dosyalarının ortak kurulumu.
//
// Test DEĞİL, yardımcıdır: inline site (A4 — `apps/sim-lab/sites/gd1.site.json` DEĞİŞMEZ ve kullanılmaz),
// Plant kurulumu, zaman ilerletme ve dizi (BSC ↔ CB ↔ PCS) başlatma sekansı.
// `*.test.ts` dosyaları bunu içe aktarır; production koduna girmez.

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { Plant } from "../site/plant";
import { expandSite, normalizeSiteSpec, type SiteSpec } from "../site/site-config";

/** Repo kökü — Stryker sandbox'ında da çalışır: `configs/` bulunana kadar yukarı yürünür. */
const findRepoRoot = (start: string): string => {
  let dir = start;
  while (!existsSync(join(dir, "configs")) && dir !== dirname(dir)) dir = dirname(dir);
  return dir;
};

export const repoRoot = findRepoRoot(__dirname);
export const templatesDir = join(repoRoot, "configs");

export interface HarnessOptions {
  /** Konteyner sayısı (varsayılan 1). */
  containers?: number;
  /** OG fider → konteyner numaraları (varsayılan `{ H04: [1] }`; çok konteynerde tümünü kapsamalı). */
  feeders?: Record<string, number[]>;
  /** `containers.aux` üstyazımı (ör. `{ pm5340: false }`). */
  aux?: Record<string, boolean | number>;
  /** OG istasyonuna AUX analizörü ekle (UC-3, `mv.stations[].auxAnalyzer`). */
  stationAux?: boolean;
  profile?: "uyumlu" | "gercek";
  /** Başlangıç SOC (%). */
  soc?: number;
  /** `sim` üstyazımı (profil/hava/kalibrasyon). */
  sim?: Record<string, unknown>;
}

/** Inline site spec'i — `tek-konteyner.site.json` şeklinde (2 BSC × 8 raf, 8 HVAC, 2 PCS). */
export function buildSpec(o: HarnessOptions = {}): SiteSpec {
  const count = o.containers ?? 1;
  const feeders = o.feeders ?? { H04: Array.from({ length: count }, (_, i) => i + 1) };
  return normalizeSiteSpec({
    name: "saha-katmani-test",
    templatesDir,
    containers: {
      count,
      bscPerContainer: 2,
      racksPerBsc: 8,
      hvacPerContainer: 8,
      hvacZoneMap: "per-bus",
      aux: {
        cb: true,
        dcMeter: true,
        dcOutput: 2,
        pm5340: true,
        imd: true,
        fss: true,
        controlPanelIo: true,
        ...(o.aux ?? {}),
      },
    },
    mv: {
      stations: [
        {
          id: "DEMO-MV-1",
          incomer: ["H01"],
          feeders,
          ...(o.stationAux ? { auxAnalyzer: true } : {}),
        },
      ],
    },
    initial: { soc: o.soc ?? 50, tempC: 25 },
    sim: {
      profile: o.profile ?? "uyumlu",
      weather: { mode: "sabit", fixedC: 25 },
      ...(o.sim ?? {}),
    },
  } as never);
}

/** Plant kurar; EMS yardımcısı: heartbeat AÇIK (aksi halde `gercek` profilde LOC → kontaktör açılır). */
export function buildPlant(o: HarnessOptions = {}): Plant {
  const p = new Plant(expandSite(buildSpec(o), repoRoot));
  p.assist.heartbeat = true;
  p.assist.hvacServerTemps = true;
  return p;
}

/** Simülasyonu 10 s'lik dilimlerle ilerletir; her dilimde EMS yardımcısı koşar. */
export function run(p: Plant, seconds: number): void {
  for (let t = 0; t < seconds; t += 10) {
    p.advance(10);
    (p as unknown as { runAssist(): void }).runAssist();
  }
}

/**
 * Uzun koşular için fizik adımını genişletir (CPU). Kontaktör kapama sıralaması (raf başına 0,4 s)
 * 0,5 s adımda çalışır — bu yüzden ÇAĞRI start sekansından SONRA yapılmalıdır.
 */
export function coarsen(p: Plant, stepS = 2): void {
  p.spec.sim.physicsStepS = stepS;
}

/** Anahtar yardımcıları (tek konteyner, BSC başına bir PCS). */
export const bscKey = (container: number, b: number): string => `C${container}.BSC-${b}`;
export const pcsKey = (container: number, b: number): string => `PCS-${(container - 1) * 2 + b}`;

/** Tüm HVAC'ları uzaktan açar (soğutma setpoint'i varsayılan). */
export function enableHvac(p: Plant): void {
  for (const h of p.hvacs.values()) h.write(0x202, 1);
}

/**
 * Bir diziyi (BSC b → CB → PCS b) devreye alır ve `kw` setpoint'ini yazar
 * (şarj negatif, deşarj pozitif — K5): Start → raflar Normal → Close (8 raf) → PCS Start → S06.
 * `hvac=false` → klimalar kapalı kalır (T11). Sekans sonunda S06 yazılmış ve 30 s koşulmuştur (rampa tamam).
 */
export function startString(p: Plant, container: number, b: number, kw: number, hvac = true): void {
  const bsc = p.bscs.get(bscKey(container, b))!;
  const pcs = p.pcss.get(pcsKey(container, b))!;
  if (hvac) enableHvac(p);
  bsc.writeHolding(40010, 2);
  run(p, 40);
  bsc.writeHolding(40010, 5);
  for (let i = 0; i < 12 && bsc.online.length < 8; i++) run(p, 10);
  pcs.writeSetting(0x0e00, 1);
  pcs.writeSetting(0x0e14, 1);
  run(p, 40);
  pcs.writeSetting(0x0e19, (kw + 0x10000) & 0xffff);
  run(p, 30);
}

/** Pipe kanalından sayısal değer okur (yoksa NaN — assert mesajı net olsun). */
export function pipeNumber(p: Plant, name: string): number {
  const v = p.pipes.read(name)?.value;
  return typeof v === "number" ? v : Number.NaN;
}

/** PM5340 benzeri FLOAT32 (2 kelime, BE) INPUT register okur. */
export function readFloat(sim: { readInputRegister(a: number): number }, address: number): number {
  const view = new DataView(new ArrayBuffer(4));
  view.setUint16(0, sim.readInputRegister(address));
  view.setUint16(2, sim.readInputRegister(address + 1));
  return view.getFloat32(0, false);
}
