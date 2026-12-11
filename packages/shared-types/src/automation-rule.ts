// Otomasyon kuralı sözleşmesi — management-service'in konfigürasyon modeli.
// Kaynak tasarım: docs/architecture/MANAGEMENT-SERVICE-MIMARISI.md §5.
// Yalnızca tip + zod şeması — davranış (değerlendirme semantiği) RuleEvaluator'dadır.

import { z } from "zod";

/**
 * Kural koşul operatörü.
 * Değerlendirme sırası: "eq" eşitlik, "neq" eşitsizlik, "gt"/"gte"/"lt"/"lte"
 * sayısal sıralama — karşılaştırma RuleEvaluator'da yapılır.
 * "stale" (FL-09): telemetri TAZE DEĞİLSE (değer yok) veya değeri `threshold`
 * ms boyunca DEĞİŞMEDİYSE koşul TRUE. Kalp atışı donması / link kaybı
 * tespiti için — bayat değerler snapshot'ta zaten düşürülür (maxAgeMs).
 */
export type RuleOperator =
  | "eq" | "neq" | "gt" | "gte" | "lt" | "lte"
  | "abs_gt" | "abs_gte"
  | "stale";

export const ruleOperatorSchema = z.enum([
  "eq", "neq", "gt", "gte", "lt", "lte", "abs_gt", "abs_gte", "stale",
]);

/**
 * Cihaz seçicisi.
 * - `ids`: doğrudan cihaz kimlikleri.
 * - `types`: cihaz tipleri — device config üst seviye `type` alanından
 *   (DeviceCatalog) çözümlenir.
 * İkisi birlikte verilirse hedef set BİRLEŞİM'dir (ids ∪ types çözümü).
 * Boş dizi anlamsızdır → şema reddeder. Seçici hiç verilmezse tüm cihazlar.
 */
export interface RuleDeviceSelector {
  ids?: string[];
  types?: string[];
}

export const ruleDeviceSelectorSchema = z
  .object({
    ids: z.array(z.string().min(1)).min(1).optional(),
    types: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict()
  .refine((d) => d.ids !== undefined || d.types !== undefined, {
    message: "device seçicisi en az bir ids veya types içermeli",
  });

/**
 * Tek koşul.
 *
 * - `device`: opsiyonel seçici — yoksa tüm cihazlar hedeftir.
 * - `telemetry`: değer adı (ör. "soc") — snapshot'tan okunur.
 * - `op` + `threshold`: karşılaştırma.
 * - `debounceMs`: koşulun kesintisiz TRUE kalması gereken süre; 0 = anında
 *   kenar (varsayılan 0).
 *
 * Sınır: koşul TRUE ise, hedef setteki EN AZ BİR cihazın değeri op'u
 * sağlıyor demektir (MIMARISI §6.2). AND semantiği `when.all` altında ayrı
 * koşullarla kurulur.
 */
export interface RuleCondition {
  device?: RuleDeviceSelector;
  telemetry: string;
  op: RuleOperator;
  threshold: number;
  debounceMs?: number;
}

export const ruleConditionSchema = z
  .object({
    device: ruleDeviceSelectorSchema.optional(),
    telemetry: z.string().min(1),
    op: ruleOperatorSchema,
    threshold: z.number(),
    debounceMs: z.number().min(0).optional(),
  })
  .strict();

/**
 * Koşul birleşimi — en az biri tanımlı ve boş olmayan `all`/`any` gerekir.
 * `all`: tüm koşullar aynı anda TRUE; `any`: en az biri TRUE.
 */
export interface AutomationRuleWhen {
  all?: RuleCondition[];
  any?: RuleCondition[];
}

export const automationRuleWhenSchema = z
  .object({
    all: z.array(ruleConditionSchema).min(1).optional(),
    any: z.array(ruleConditionSchema).min(1).optional(),
  })
  .strict()
  .refine((w) => w.all !== undefined || w.any !== undefined, {
    message: "when en az bir all veya any koşul grubu içermeli",
  });

/**
 * Kural aksiyonu — discriminant union.
 *
 * - `command`: cihaz komutu çalıştır (device config'ten çözümlenir;
 *   CommandJobBuilder). `params` komut şablonlarına (`{{param}}`) verilir.
 * - `container-command`: konteyner cihazına komut (WS4 D4) — field tier.
 * - `maneuver` / `operation` (KURAL-MOTORU-V2 §3.1): manevra/operasyon
 *   kaydını web-service yürütücüsüne DELEGE eder (iç token kanalı). `name`
 *   kayıt adıdır — management-service kaydı YÜKLEMEZ, içeriği bilmez;
 *   varlık doğrulaması yürütücüdedir (bilinmeyen/disabled → aksiyon fail,
 *   kademeli bozulma).
 * - `log`: TamperLogger'a imzalı olay yaz (kategori app). `eventCode`
 *   verilmezse "auto_rule_fired".
 * - `notify`: AlertNotifier bildirimi — eventCode kural adından türetilir
 *   (`auto_rule_<name>`), AlertNotifier'ın kendi cooldown'u uygulanır.
 *
 * Aksiyonlar sırayla çalışır; biri başarısız olursa sonrakiler devam eder
 * (kademeli bozulma — MIMARISI §7).
 */
export type RuleAction =
  | {
      action: "command";
      deviceId: string;
      command: string;
      params?: Record<string, unknown>;
    }
  | {
      /**
       * Konteyner cihazına komut (WS4 D4) — field tier kuralları için.
       * Komut, field web-service komut proxy rotası üzerinden tünelden
       * konteynerin kendi komut hattına iletilir (katman sızmaz).
       */
      action: "container-command";
      containerId: string;
      deviceId: string;
      command: string;
      params?: Record<string, unknown>;
    }
  | {
      /** Manevra yürütme delegasyonu (KURAL-MOTORU-V2 §3.1) — web-service iç token. */
      action: "maneuver";
      name: string;
      params?: Record<string, unknown>;
    }
  | {
      /** Operasyon yürütme delegasyonu (KURAL-MOTORU-V2 §3.1) — web-service iç token. */
      action: "operation";
      name: string;
      params?: Record<string, unknown>;
    }
  | {
      action: "log";
      level: "info" | "warn" | "error";
      eventCode?: string;
      message?: string;
    }
  | { action: "notify" };

export const ruleActionSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("command"),
      deviceId: z.string().min(1),
      command: z.string().min(1),
      params: z.record(z.unknown()).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("container-command"),
      containerId: z.string().min(1),
      deviceId: z.string().min(1),
      command: z.string().min(1),
      params: z.record(z.unknown()).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("maneuver"),
      name: z.string().min(1),
      params: z.record(z.unknown()).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("operation"),
      name: z.string().min(1),
      params: z.record(z.unknown()).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("log"),
      level: z.enum(["info", "warn", "error"]),
      eventCode: z.string().min(1).optional(),
      message: z.string().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("notify"),
    })
    .strict(),
]);

/**
 * Otomasyon kuralı.
 *
 * - `name`: benzersiz — log/notify eventCode türetiminde kimlik.
 * - `enabled`: varsayılan true (tüketici çözümler).
 * - `cooldownMs`: aksiyon seti çalıştıktan sonra yeni yükselen kenarın
 *   bastırıldığı süre (varsayılan 0 = her kenar tetikler).
 * - `armAfterFalse`: true ise kural ilk açılışta (servis başlangıcı) koşul zaten
 *   TRUE olsa bile ATEŞLEMEZ; önce en az bir kez FALSE görülmesi gerekir.
 *   Kurtarma (recovery) kuralları için: "E-stop kalktı" bir GEÇİŞTİR, başlangıçta
 *   E-stop'un zaten kapalı olması kurtarma manevrasını tetiklememeli (NEW-7).
 * - `when` + `then`: bkz. ilgili tipler.
 *
 * Değerlendirme kenar-tetikli ve dedup'ludur — RuleEvaluator sözleşmesi
 * (MIMARISI §6): inactive→active geçişinde aksiyonlar BİR kez çalışır.
 */
export interface AutomationRule {
  name: string;
  enabled?: boolean;
  cooldownMs?: number;
  armAfterFalse?: boolean;
  when: AutomationRuleWhen;
  then: RuleAction[];
}

export const automationRuleSchema = z
  .object({
    name: z.string().min(1),
    enabled: z.boolean().optional(),
    cooldownMs: z.number().min(0).optional(),
    armAfterFalse: z.boolean().optional(),
    when: automationRuleWhenSchema,
    then: z.array(ruleActionSchema).min(1),
  })
  .strict();

/** Kural dosyasının kök yapısı — `rules.json` (MIMARISI §5). */
export interface AutomationRulesFile {
  rules: AutomationRule[];
}

/**
 * Kural dosyası şeması — STRICT: bilinmeyen anahtar her seviyede REDDEDİLİR
 * (strip yok). Gerekçe: kural dosyası operatör/geliştirici el yazımıdır;
 * yazım hatası sessizce düşürülmemeli, açılışta fail-fast yakalanmalıdır
 * (MIMARISI §5, §8).
 */
export const automationRulesSchema = z
  .object({
    rules: z.array(automationRuleSchema).min(1),
  })
  .strict();
