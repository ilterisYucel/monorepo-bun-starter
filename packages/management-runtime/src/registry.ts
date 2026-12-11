// Extension registry — statik yükleme + sdkVersion/tier kapıları (SPEC K6/K7).
// Dynamic import YOK: workspace paketleri doğrudan kaydedilir (plugin-sdk deseni).
import type { ExtensionManifest, IManagementExtension, ManagementTier } from "./extension.js";
import { MANAGEMENT_SDK_VERSION, appliesToTier, validateManifest } from "./manifest.js";

export interface RegisterResult {
  ok: boolean;
  error?: string;
}

/**
 * Extension kayıt defteri — jenerik; kayıt sırası korunur.
 * Aynı id iki kez kaydedilemez; uyumsuz manifest reddedilir.
 */
export class ExtensionRegistry {
  private readonly items = new Map<string, IManagementExtension>();

  constructor(private readonly sdkVersion: string = MANAGEMENT_SDK_VERSION) {}

  /** Komut — extension'ı doğrular ve kaydeder. */
  register(extension: IManagementExtension): RegisterResult {
    const result = validateManifest(extension.manifest, this.sdkVersion);
    if (!result.ok) return { ok: false, error: result.error };
    const manifest = result.value;
    if (this.items.has(manifest.id)) {
      return { ok: false, error: `extension zaten kayıtlı: ${manifest.id}` };
    }
    this.items.set(manifest.id, extension);
    return { ok: true };
  }

  /** Sorgu — id ile extension. */
  get(id: string): IManagementExtension | undefined {
    return this.items.get(id);
  }

  /** Sorgu — kayıtlı tüm extension'lar (kayıt sırası). */
  list(): IManagementExtension[] {
    return [...this.items.values()];
  }

  /** Sorgu — tier'a uygulanan extension'lar (K6). */
  forTier(tier: ManagementTier): IManagementExtension[] {
    return this.list().filter((extension) => appliesToTier(extension.manifest, tier));
  }

  /** Sorgu — kayıt sayısı. */
  size(): number {
    return this.items.size;
  }

  /** Komut — tüm extension'ları boşaltır. */
  clear(): void {
    this.items.clear();
  }
}

/** Sorgu — manifest'i doğrulanmış extension mı? (registry dışı ön kontrol). */
export function isLoadable(
  extension: IManagementExtension,
  sdkVersion: string = MANAGEMENT_SDK_VERSION,
): { ok: true; manifest: ExtensionManifest } | { ok: false; error: string } {
  const result = validateManifest(extension.manifest, sdkVersion);
  if (!result.ok) return result;
  return { ok: true, manifest: result.value };
}
