import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import type {
  HubAccessRequest,
  HubPeerSummary,
  HubSessionInput,
  HubSessionResult,
  IHubTunnelPort,
} from "../../domain/ports/hub-tunnel";

/**
 * Sıkıştırılmış yanıt gövdesini şeffafça açar (fetch'e elle Accept-Encoding
 * verildiğinde runtime otomatik açmaz). Bilinmeyen kodlama/başlıksız mock
 * yanıt olduğu gibi döner.
 */
async function decodeBody(response: Response): Promise<Response> {
  const encoding = response.headers?.get?.("content-encoding")?.toLowerCase() ?? "";
  if (encoding === "" || encoding === "identity") return response;
  if (encoding !== "gzip" && encoding !== "x-gzip" && encoding !== "br" && encoding !== "deflate") {
    return response;
  }
  const raw = new Uint8Array(await response.arrayBuffer());
  let bytes = raw;
  try {
    bytes =
      encoding === "br"
        ? brotliDecompressSync(raw)
        : encoding === "deflate"
          ? inflateSync(raw)
          : gunzipSync(raw);
  } catch {
    // Runtime (Bun fetch) gövdeyi zaten otomatik açmış olabilir; ham gövdeyi koru.
    bytes = raw;
  }
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  return new Response(bytes, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Hub-servis consumer client yapılandırması. */
export interface HubConsumerClientConfig {
  /** Hub-servis taban URL (örn. http://hub:5003). */
  baseUrl: string;
  /** Consumer token (peer token'ından AYRI). */
  token: string;
  /** Test enjeksiyonu için fetch. */
  fetchImpl?: typeof fetch;
  /** Erişim isteği üst sınırı (ms) — varsayılan 90000. */
  timeoutMs?: number;
}

/** Hub REST hatası. */
export class HubConsumerError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
  ) {
    super(`[HubConsumer] ${path} → HTTP ${status}`);
    this.name = "HubConsumerError";
  }
}

/**
 * HubConsumerClient — `IHubTunnelPort`'un fetch tabanlı adaptörü.
 *
 * Framework bilmez; `fetch` enjekte edilebilir. Hub'ın REST yüzeyi:
 * `GET /peers`, `GET /peers/:pid/services/:sid/*` (opak), `POST /sessions`.
 */
export class HubConsumerClient implements IHubTunnelPort {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(config: HubConsumerClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.token = config.token;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.timeoutMs = config.timeoutMs ?? 90_000;
  }

  async peers(): Promise<HubPeerSummary[]> {
    const data = await this.json<{ peers: HubPeerSummary[] }>("/peers");
    return data.peers;
  }

  openSession(input: HubSessionInput): Promise<HubSessionResult> {
    return this.json<HubSessionResult>("/sessions", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  /** Opak programatik erişim — ham Response (stream/JSON çağıran çözümler). */
  async access(request: HubAccessRequest): Promise<Response> {
    const path = request.path.startsWith("/") ? request.path : `/${request.path}`;
    const url = `${this.baseUrl}/peers/${encodeURIComponent(request.peerId)}/services/${encodeURIComponent(request.serviceId)}${path}`;
    // Kaybolan yanıt stream slotunu süresiz tutmasın: çağıranın sinyali varsa onu,
    // yoksa kendi zaman aşımını uygula (iptal, hub tarafındaki stream'i serbest bırakır).
    const response = await this.fetchImpl(url, {
      method: request.method ?? "GET",
      headers: this.headers(request.headers),
      body: request.body,
      signal: request.signal ?? AbortSignal.timeout(this.timeoutMs),
    });
    return decodeBody(response);
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      authorization: `Bearer ${this.token}`,
      "content-type": "application/json",
      "accept-encoding": "gzip, br",
      ...extra,
    };
  }

  private async json<T>(
    path: string,
    init?: { method?: string; body?: string },
  ): Promise<T> {
    const response = await decodeBody(
      await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: init?.method ?? "GET",
        headers: this.headers(),
        body: init?.body,
      }),
    );
    if (!response.ok) throw new HubConsumerError(path, response.status);
    return (await response.json()) as T;
  }
}
