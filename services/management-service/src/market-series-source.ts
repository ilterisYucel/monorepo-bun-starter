// EPİAŞ market serisi istemcisi — management-service arbitraj motoru için.
// Site web-service'in iç ucundan (`/api/internal/market/series`) PTF/SMF okur;
// kimlik `x-internal-token` (fail-closed: token yoksa istek atılmaz → boş dizi).
import type { MarketSeriesPoint, MarketSeriesReader } from "@gd-monorepo/management-runtime";

export interface HttpMarketSeriesConfig {
  baseUrl: string;
  internalToken?: string;
  /** Test enjeksiyonu. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const EMPTY: MarketSeriesPoint[] = [];

/** Sorgu — web-service iç ucundan piyasa serisi (hata → boş, kademeli bozulma). */
export class HttpMarketSeriesSource implements MarketSeriesReader {
  private readonly baseUrl: string;
  private readonly internalToken: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(config: HttpMarketSeriesConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.internalToken = config.internalToken;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.timeoutMs = config.timeoutMs ?? 10_000;
  }

  async series(
    name: "ptf" | "gip_wap" | "smf",
    from: Date,
    to: Date,
  ): Promise<MarketSeriesPoint[]> {
    if (this.internalToken === undefined || this.internalToken.length === 0) return EMPTY;
    const url =
      `${this.baseUrl}/api/internal/market/series?series=${encodeURIComponent(name)}` +
      `&from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;
    try {
      const res = await this.fetchImpl(url, {
        headers: { "x-internal-token": this.internalToken },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) return EMPTY;
      const body = (await res.json()) as { points?: Array<{ timestamp?: unknown; value?: unknown }> };
      const points = body.points ?? [];
      return points
        .filter(
          (p): p is { timestamp: string; value: number } =>
            typeof p.timestamp === "string" &&
            typeof p.value === "number" &&
            Number.isFinite(p.value),
        )
        .map((p) => ({ timestamp: p.timestamp, value: p.value }));
    } catch {
      return EMPTY;
    }
  }
}
