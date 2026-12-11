#!/usr/bin/env bun
/**
 * stack-data-usage — konteyner başına telemetri verisi büyümesini ölçer.
 *
 * Kullanım:
 *   bun tools/stack-data-usage.mjs            # tablo + önceki ölçüme göre günlük büyüme
 *   bun tools/stack-data-usage.mjs --json     # makine okunur çıktı
 *
 * Kaynak: her tier'ın `container-N-timescaledb` konteynerinde `battery` DB'si.
 * Ölçüm: toplam DB boyutu, device_* satır sayısı (istatistik tahmini), en büyük
 * 3 tablo, sıkıştırılmış chunk oranı — ve DATA_ROOT disk boş alanı.
 *
 * Snapshot: `deployment/test-stack/data-usage.json` (gitignore'lu) — ikinci
 * çalıştırmadan itibaren Δ bayt/gün ve 1 TB projeksiyonu basılır.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statfsSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const SNAPSHOT = resolve(ROOT, "deployment/test-stack/data-usage.json");
const TIERS = ["container-1", "container-2", "container-3", "container-4"];
const SITE_CONTAINER = "test-site-timescaledb";

function psql(container, sql) {
  try {
    return execFileSync(
      "docker",
      ["exec", container, "psql", "-U", "postgres", "-d", "battery", "-t", "-A", "-F", "\t", "-c", sql],
      { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    return undefined;
  }
}

/** Sorgu — konteynerin DB ölçümü (yoksa undefined). */
function measureTier(tier) {
  const container = `${tier}-timescaledb`;
  const base = psql(
    container,
    `select pg_database_size('battery'),
            coalesce((select sum(n_live_tup) from pg_stat_user_tables
                       where schemaname = '_timescaledb_internal'), 0)`,
  );
  if (base === undefined) return undefined;
  const [bytesRaw, rowsRaw] = base.split("\t");
  const tables = (psql(
    container,
    `select hypertable_name, hypertable_size(hypertable_name::regclass)
       from timescaledb_information.hypertables
      order by hypertable_size(hypertable_name::regclass) desc limit 3`,
  ) ?? "")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name, size] = line.split("\t");
      return { name, bytes: Number(size) };
    });
  const chunks = psql(
    container,
    `select count(*) filter (where is_compressed), count(*) from timescaledb_information.chunks`,
  );
  const [compressed, totalChunks] = (chunks ?? "0\t0").split("\t").map(Number);
  return {
    container,
    bytes: Number(bytesRaw),
    rows: Number(rowsRaw),
    tables,
    compressedChunks: compressed,
    totalChunks,
  };
}

function human(bytes) {
  if (!Number.isFinite(bytes)) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

function dataRootFree() {
  let root = process.env.DATA_ROOT ?? resolve(ROOT, "deployment/test-stack/data");
  // DATA_ROOT verilmediyse çalışan konteynerin gerçek mount kaynağından türet
  // (USB modunda yol env'siz de doğru görünsün).
  if (!existsSync(root)) {
    try {
      const raw = execFileSync(
        "docker",
        ["inspect", "container-1-timescaledb", "--format", "{{json .Mounts}}"],
        { encoding: "utf-8" },
      ).trim();
      const src = JSON.parse(raw)[0]?.Source;
      if (src) root = dirname(dirname(src)); // <root>/container-1/timescale
    } catch {
      // konteyner yok — varsayılan yolda kal
    }
  }
  try {
    const st = statfsSync(root);
    return { root, freeBytes: st.bavail * st.bsize, totalBytes: st.blocks * st.bsize };
  } catch {
    return undefined;
  }
}

const previous = existsSync(SNAPSHOT)
  ? JSON.parse(readFileSync(SNAPSHOT, "utf-8"))
  : undefined;
const now = Date.now();
const measured = TIERS.map((tier) => ({ tier, ...measureTier(tier) })).filter((t) => t.bytes !== undefined);
const site = psql(SITE_CONTAINER, `select pg_database_size('battery')`);

const rows = measured.map((tier) => {
  const prev = previous?.tiers?.[tier.tier];
  const days = previous ? (now - previous.at) / 86_400_000 : 0;
  // Kısa aralıklı ölçümlerde gürültü → en az 30 dk arayla Δ hesapla.
  const perDay = prev && days >= 0.02 ? (tier.bytes - prev.bytes) / days : undefined;
  return {
    tier: tier.tier,
    size: tier.bytes,
    rows: tier.rows,
    compressed: `${tier.compressedChunks}/${tier.totalChunks}`,
    top: tier.tables[0] ? `${tier.tables[0].name} · ${human(tier.tables[0].bytes)}` : "—",
    perDay,
    yearToTb: perDay !== undefined && perDay > 0 ? (perDay * 365) / 1e12 : undefined,
  };
});

const free = dataRootFree();
const snapshot = { at: now, tiers: Object.fromEntries(measured.map((t) => [t.tier, { bytes: t.bytes, rows: t.rows }])) };
mkdirSync(dirname(SNAPSHOT), { recursive: true });
writeFileSync(SNAPSHOT, JSON.stringify(snapshot, null, 2) + "\n");

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ at: now, tiers: rows, siteBytes: Number(site ?? 0), disk: free }, null, 2));
} else {
  console.log(`\nVeri kökü : ${free?.root ?? "(yok)"} — boş ${free ? human(free.freeBytes) : "—"} / ${free ? human(free.totalBytes) : "—"}\n`);
  console.log("tier          boyut      satır (tahm.)  chunk(comp/top)  en büyük tablo            Δ/gün      1 yıl");
  for (const row of rows) {
    console.log(
      `${row.tier.padEnd(13)} ${human(row.size).padStart(8)}  ${String(row.rows).padStart(14)}  ${row.compressed.padStart(15)}  ${row.top.padEnd(25)} ${row.perDay === undefined ? "—" : human(row.perDay).padStart(8)}  ${row.yearToTb === undefined ? "—" : `${row.yearToTb.toFixed(2)} TB`}`,
    );
  }
  console.log(`\nsite (referans) : ${human(Number(site ?? 0))}  · ilk ölçümde Δ boş (tekrar çalıştırınca günlük büyüme çıkar)`);
}
