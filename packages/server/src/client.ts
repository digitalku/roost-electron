import { lookup } from "node:dns/promises";
import { createWriteStream } from "node:fs";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { checkEvent, type Event, type Outcome, type Request } from "@roost/contract";
import { logger } from "@roost/core";
import { isLocalAddress } from "./addresses.js";
import { DEFAULT_REMOTE_PORT, REMOTE_API_VERSION } from "./sharing.js";

const log = logger("remote-client");

/** What `GET /api/1/hello` answers (`REMOTE.md` RR-4). */
export interface RemoteHello {
  readonly api: number;
  readonly build: string;
  readonly library: { readonly id: string; readonly name: string } | null;
  readonly upload: boolean;
}

/** What the event stream is doing, for the window's status bar (ADR-0074 §3.8). */
export type StreamState = "connected" | "reconnecting";

/** Why the event stream stopped for good: the token went, or the library did. */
export type StreamEnd = "not_paired" | "not_shared";

export interface StreamListener {
  /**
   * The stream is open, each time it opens. A window waits for the first one
   * before it draws, or a picture drawn meanwhile is announced to nobody.
   */
  opened?(): void;
  event(event: Event): void;
  state(state: StreamState): void;
  ended(why: StreamEnd): void;
}

export interface ClientOptions {
  /** How a host name becomes addresses. Replaced by tests. */
  readonly resolve?: (host: string) => Promise<readonly string[]>;
  /** The longest wait between two attempts to reach the stream again. */
  readonly maxBackoffMs?: number;
  /** How long the stream may say nothing before it is taken as gone. */
  readonly silenceMs?: number;
}

/**
 * Nothing for this long, and the stream is reopened. The server says `: ping`
 * every 25 seconds, so two of them missed is a connection that is not there.
 */
const SILENCE_MS = 60_000;

const MAX_BACKOFF_MS = 10_000;

/** The statuses whose response may not carry a body. */
const NULL_BODY = new Set([101, 204, 205, 304]);

/**
 * An address as somebody typed it, made into the origin a client keeps:
 * `http://host:port`, with the port `REMOTE.md` names when none was given.
 * `undefined` when it is not an address this protocol has.
 *
 * Plain HTTP only (RR-3). A path, a query or a user name is refused rather than
 * dropped, because an address that means something else to the person who
 * typed it should not quietly become this one.
 */
export function normaliseAddress(typed: string): string | undefined {
  const trimmed = typed.trim();
  if (trimmed === "") return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  if ((url.pathname !== "/" && url.pathname !== "") || url.search !== "" || url.hash !== "") {
    return undefined;
  }
  if (url.hostname === "") return undefined;
  // `URL` drops a port that is the scheme's own, so 80 is put back by hand.
  const port = url.port === "" ? (/:80$/.test(trimmed) ? 80 : DEFAULT_REMOTE_PORT) : url.port;
  return `http://${url.hostname}:${port}`;
}

async function resolveHost(host: string): Promise<readonly string[]> {
  const found = await lookup(host, { all: true });
  return found.map((entry) => entry.address);
}

/**
 * A window's side of `REMOTE.md` (ADR-0074): the requests, the bytes and the
 * events of a library another Roost shares, from main.
 *
 * Every method answers an {@link Outcome} or a `Response` and none of them
 * throws for anything the network does, because a library across a network is
 * one that is sometimes not there, and that is an answer for the window rather
 * than a crash in main.
 */
export class RemoteClient {
  /** The origin as the person gave it, `http://host:port`. */
  readonly origin: string;
  /** The same server by the address it was found at, so every request goes where the check said. */
  readonly #base: string;
  #token: string | null;
  readonly #maxBackoffMs: number;
  readonly #silenceMs: number;

  private constructor(origin: string, base: string, token: string | null, options: ClientOptions) {
    this.origin = origin;
    this.#base = base;
    this.#token = token;
    this.#maxBackoffMs = options.maxBackoffMs ?? MAX_BACKOFF_MS;
    this.#silenceMs = options.silenceMs ?? SILENCE_MS;
  }

  /**
   * A client for `origin`, once its host has been found **on a local network**
   * (ADR-0074 §3.8). Every address the name resolves to must be one, so a name
   * that points anywhere on the internet is refused before a byte is sent.
   */
  static async connect(
    origin: string,
    token: string | null,
    options: ClientOptions = {},
  ): Promise<Outcome<RemoteClient>> {
    const url = new URL(origin);
    const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
    let addresses: readonly string[];
    try {
      addresses = isIP(host) === 0 ? await (options.resolve ?? resolveHost)(host) : [host];
    } catch {
      return unreachable(`${url.host} could not be found on this network`);
    }
    if (addresses.length === 0 || !addresses.every((address) => isLocalAddress(address))) {
      return {
        ok: false,
        problem: {
          code: "not_a_local_address",
          message: `${url.host} is not on a local network, and Roost connects only to one`,
          detail: {},
        },
      };
    }
    // IPv4 first, as the server lists its own addresses: it is what a home
    // router hands out, and an IPv6 one may be link-local and need a zone.
    const chosen = [...addresses].sort((a, b) => isIP(a) - isIP(b))[0] ?? host;
    const base =
      isIP(chosen) === 6 ? `http://[${chosen}]:${url.port}` : `http://${chosen}:${url.port}`;
    return { ok: true, value: new RemoteClient(origin, base, token, options) };
  }

  get token(): string | null {
    return this.#token;
  }

  set token(token: string | null) {
    this.#token = token;
  }

  async hello(): Promise<Outcome<RemoteHello>> {
    const answer = await this.#fetch(`/api/${REMOTE_API_VERSION}/hello`, { method: "GET" });
    if (!answer.ok) return answer;
    const body = await readBody(answer.value);
    if (body === undefined || typeof Reflect.get(body, "build") !== "string") {
      return unreachable(`${this.origin} is not a Roost that shares a library`);
    }
    const shared = Reflect.get(body, "library");
    const id = isObject(shared) ? shared["id"] : undefined;
    const name = isObject(shared) ? shared["name"] : undefined;
    const library = typeof id === "string" && typeof name === "string" ? { id, name } : null;
    return {
      ok: true,
      value: {
        api: Number(Reflect.get(body, "api")),
        build: String(Reflect.get(body, "build")),
        library,
        upload: Reflect.get(body, "upload") === true,
      },
    };
  }

  /** Pairs under the library's password (RR-5), and keeps the token it is given. */
  async pair(password: string, device: string): Promise<Outcome<string>> {
    const answer = await this.#fetch(`/api/${REMOTE_API_VERSION}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password, device }),
    });
    if (!answer.ok) return answer;
    const body = await readBody(answer.value);
    if (body === undefined) return unreachable(`${this.origin} answered pairing with nothing`);
    const token = Reflect.get(body, "token");
    if (answer.value.ok && typeof token === "string") {
      this.#token = token;
      return { ok: true, value: token };
    }
    return problemOf(body, answer.value.status);
  }

  /** One contract request, answered as the server's engine answered it (RR-8). */
  async request(request: Request): Promise<Outcome<unknown>> {
    const answer = await this.#fetch(`/api/${REMOTE_API_VERSION}/request`, {
      method: "POST",
      headers: { "content-type": "application/json", ...this.#authorization() },
      body: JSON.stringify(request),
    });
    if (!answer.ok) return answer;
    const body = await readBody(answer.value);
    if (body !== undefined && body["ok"] === true && "value" in body) {
      return { ok: true, value: body["value"] };
    }
    return problemOf(body, answer.value.status);
  }

  /**
   * A `roost://` request, answered from `/bytes/` at the same path (RR-13).
   *
   * The address is the window's own, so the derive time in a thumbnail's
   * address and `immutable` caching work as they do for a library on this
   * machine. A server that cannot be reached is a 502, which an `<img>` shows
   * as a picture that is not there.
   */
  async bytes(request: globalThis.Request): Promise<globalThis.Response> {
    const url = new URL(request.url);
    const headers: Record<string, string> = { ...this.#authorization() };
    for (const name of ["range", "if-none-match", "if-modified-since"]) {
      const value = request.headers.get(name);
      if (value !== null) headers[name] = value;
    }
    try {
      const answer = await fetch(`${this.#base}/bytes/${url.host}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
      });
      return new Response(NULL_BODY.has(answer.status) ? null : answer.body, {
        status: answer.status,
        headers: answer.headers,
      });
    } catch {
      return new Response(null, { status: 502 });
    }
  }

  /**
   * Writes one asset's file to `path`, for handing it to the desktop
   * (ADR-0074 §3.5). `false` when the server has no such file or cannot be
   * reached; whatever was written by then is the caller's to remove.
   */
  async download(id: string, path: string): Promise<boolean> {
    try {
      const answer = await fetch(`${this.#base}/bytes/file/${id}`, {
        headers: this.#authorization(),
      });
      if (!answer.ok || answer.body === null) return false;
      await pipeline(
        // The cast names the same stream by its Node type: `Response.body` is
        // typed from the DOM's lib and `fromWeb` from `node:stream/web`'s.
        Readable.fromWeb(answer.body as unknown as NodeReadableStream<Uint8Array>),
        createWriteStream(path, { flags: "wx" }),
      );
      return true;
    } catch (error) {
      log.warn("a file could not be downloaded", {
        reason: error instanceof Error ? error.message : "unknown",
      });
      return false;
    }
  }

  /** One stored thumbnail's bytes, or `undefined`. For a drag's picture. */
  async thumbnail(id: string, size: number): Promise<Buffer | undefined> {
    try {
      const answer = await fetch(`${this.#base}/bytes/thumb/${id}@${size}`, {
        headers: this.#authorization(),
      });
      return answer.ok ? Buffer.from(await answer.arrayBuffer()) : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Listens to the server's events until stopped (RR-12).
   *
   * A stream that drops is reopened, waiting longer each time up to a limit,
   * and a stream that comes back hands the listener a `library:changed`,
   * because whatever happened meanwhile is not repeated. A stream answered
   * `401` or `503` is over: the token was unpaired, or the library is no
   * longer shared, and trying again would only be asked the same question.
   */
  events(listener: StreamListener): () => void {
    let stopped = false;
    let controller: AbortController | undefined;
    void (async () => {
      let backoff = 1_000;
      let wasConnected = false;
      while (!stopped) {
        controller = new AbortController();
        let silence: ReturnType<typeof setTimeout> | undefined;
        const quiet = (): void => {
          if (silence !== undefined) clearTimeout(silence);
          silence = setTimeout(() => controller?.abort(), this.#silenceMs);
        };
        try {
          quiet();
          const answer = await fetch(`${this.#base}/api/${REMOTE_API_VERSION}/events`, {
            headers: this.#authorization(),
            signal: controller.signal,
          });
          if (answer.status === 401 || answer.status === 503) {
            clearTimeout(silence);
            listener.ended(answer.status === 401 ? "not_paired" : "not_shared");
            return;
          }
          if (!answer.ok || answer.body === null)
            throw new Error(`events answered ${answer.status}`);
          backoff = 1_000;
          listener.opened?.();
          if (wasConnected) {
            listener.state("connected");
            listener.event({ type: "library:changed" });
          }
          wasConnected = true;
          await readEvents(answer.body, (event) => listener.event(event), quiet);
        } catch {
          // A drop, a refusal, or the silence: all of them are tried again.
        } finally {
          if (silence !== undefined) clearTimeout(silence);
        }
        if (stopped) return;
        listener.state("reconnecting");
        wasConnected = true;
        await new Promise((resolve) => setTimeout(resolve, backoff));
        backoff = Math.min(backoff * 2, this.#maxBackoffMs);
      }
    })();
    return () => {
      stopped = true;
      controller?.abort();
    };
  }

  #authorization(): Record<string, string> {
    return this.#token === null ? {} : { authorization: `Bearer ${this.#token}` };
  }

  async #fetch(path: string, init: RequestInit): Promise<Outcome<globalThis.Response>> {
    try {
      return { ok: true, value: await fetch(`${this.#base}${path}`, init) };
    } catch {
      return unreachable(`${this.origin} cannot be reached`);
    }
  }
}

/** Reads `event:`/`data:` blocks off a server-sent stream, handing each `Event` on. */
async function readEvents(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: Event) => void,
  onTraffic: () => void,
): Promise<void> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffered = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    onTraffic();
    buffered += decoder.decode(value, { stream: true });
    let end = buffered.indexOf("\n\n");
    while (end !== -1) {
      const block = buffered.slice(0, end);
      buffered = buffered.slice(end + 2);
      end = buffered.indexOf("\n\n");
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data === "") continue;
      try {
        // Checked as the renderer checks an engine's event: at the receiving end.
        const checked = checkEvent(JSON.parse(data));
        if (checked.ok) onEvent(checked.value);
        else log.warn("dropped an event from the server", { reason: checked.reason });
      } catch {
        log.warn("dropped an event that is not JSON");
      }
    }
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readBody(answer: globalThis.Response): Promise<Record<string, unknown> | undefined> {
  try {
    const value: unknown = await answer.json();
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The server's own problem when it said one (RR-7, §7), or one saying what came back. */
function problemOf(body: Record<string, unknown> | undefined, status: number): Outcome<never> {
  const problem = body?.["problem"];
  if (isObject(problem) && typeof problem["code"] === "string") {
    return {
      ok: false,
      problem: {
        code: problem["code"],
        message: typeof problem["message"] === "string" ? problem["message"] : problem["code"],
        detail: {},
      },
    };
  }
  return unreachable(`the other machine answered ${status}`);
}

function unreachable(message: string): Outcome<never> {
  return { ok: false, problem: { code: "remote_unreachable", message, detail: {} } };
}
