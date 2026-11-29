import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Event,
  LibrarySummary,
  Outcome,
  Request,
  RequestType,
  WireAssetDetail,
  WireExportReport,
  WireProblem,
  WireRecentLibrary,
  WireRemoteFound,
} from "@roost/contract";
import { type AssetId, fileNameFor, type HandoffKind, handoffName, logger } from "@roost/core";
import {
  normaliseAddress,
  RemoteClient,
  type RemoteEntry,
  type RemoteLibraries,
} from "@roost/server";

const log = logger("remote-window");

/** How long opening waits for the event stream before it draws anyway. */
const STREAM_WAIT_MS = 3_000;

/**
 * The requests a window keeps on this machine while a library on another one
 * is open (ADR-0074 §3.1): the application's own, and the picker's. Everything
 * else is the library's, and goes to the machine it is on.
 */
export const KEPT_HERE: ReadonlySet<RequestType> = new Set<RequestType>([
  "library:create",
  "recent:list",
  "recent:forget",
  "recent:pin",
  "dialog:openLibrary",
  "dialog:chooseLocation",
  "app:quit",
  "app:about",
  "link:open",
  "clipboard:copyText",
  "remote:status",
  "remote:share",
  "remote:revoke",
  "remote:find",
]);

/**
 * What a library on another machine cannot do from this window yet, or at all
 * (ADR-0074 §3.3 to §3.6), answered here rather than sent: each of them needs a
 * file on one machine that is on the other. An import, a paste, a thumbnail or
 * a subtitle from a file here are the uploads of part 2; *Open externally* is
 * part 3; a path on the server is no use here, ever.
 */
const REFUSED_HERE: ReadonlyMap<RequestType, string> = new Map<RequestType, string>([
  ["dialog:chooseImport", "Importing into a library on another machine is not built yet"],
  ["dialog:chooseEagle", "Importing into a library on another machine is not built yet"],
  ["import:paths", "Importing into a library on another machine is not built yet"],
  ["clipboard:paste", "Pasting into a library on another machine is not built yet"],
  ["asset:thumbnail", "A thumbnail from this machine cannot be set on another one yet"],
  ["dialog:chooseSubtitle", "A subtitle from this machine cannot be added on another one yet"],
  ["asset:openExternally", "Opening a file from another machine is not built yet"],
  ["asset:reveal", "The file is on another machine"],
  ["asset:copyPath", "The file is on another machine"],
]);

/** What the window needs from main while a library elsewhere is open. */
export interface RemoteHost {
  /** This build, which the other machine's must be (ADR-0074 §3.7). */
  readonly build: string;
  /** What the other machine lists this one as: its host name. */
  readonly device: string;
  readonly libraries: RemoteLibraries;
  /** Hands an event to every window. */
  broadcast(event: Event): void;
}

interface Session {
  readonly entry: RemoteEntry;
  readonly client: RemoteClient;
  readonly stopEvents: () => void;
}

/**
 * The library open on another machine, if one is (ADR-0074).
 *
 * The window's requests reach it through {@link request}, its `roost://`
 * through {@link bytes}, and its events arrive from the server's stream. The
 * local engine holds no library meanwhile, because the application has one
 * library open at a time (ADR-0020).
 */
export class RemoteWindow {
  readonly #host: RemoteHost;
  #session: Session | undefined;
  /** This session's handoff directory, made the first time something is handed out. */
  #handoffs: Promise<string> | undefined;
  readonly #lastHandoff = new Map<HandoffKind, string>();

  constructor(host: RemoteHost) {
    this.#host = host;
  }

  /** The libraries on other machines this one remembers, for the recent list. */
  get libraries(): RemoteLibraries {
    return this.#host.libraries;
  }

  get isOpen(): boolean {
    return this.#session !== undefined;
  }

  /** Whether a request is answered on this machine, or refused here, while this is open. */
  refusal(type: RequestType): WireProblem | undefined {
    const message = REFUSED_HERE.get(type);
    return message === undefined
      ? undefined
      : { code: "not_allowed_remotely", message, detail: {} };
  }

  /**
   * Finds what is shared at a typed address and remembers it, so that the
   * picker opens it as it opens any recent library (`remote:find`).
   */
  async find(address: string): Promise<Outcome<WireRemoteFound>> {
    const origin = normaliseAddress(address);
    if (origin === undefined) {
      return problem(
        "invalid_request",
        `${address} is not an address Roost can connect to; type it as 192.168.1.20 or 192.168.1.20:7387`,
      );
    }
    const connected = await RemoteClient.connect(origin, null);
    if (!connected.ok) return connected;
    const hello = await connected.value.hello();
    if (!hello.ok) return hello;
    const mismatch = this.#mismatch(origin, hello.value.build);
    if (mismatch !== undefined) return { ok: false, problem: mismatch };
    const library = hello.value.library;
    if (library === null) return problem("not_shared", `${hostOf(origin)} shares no library now`);
    const entry = await this.#host.libraries.remember(origin, library);
    return { ok: true, value: { root: entry.key, name: entry.name } };
  }

  /**
   * Opens a remembered library on another machine, pairing first with
   * `password` when there is no token for it (RR-5). The window asks for the
   * password on `password_required`, as it does for a library here.
   */
  async open(key: string, password?: string): Promise<Outcome<LibrarySummary>> {
    this.close();
    const entry = await this.#host.libraries.find(key);
    if (entry === undefined) return problem("library_not_found", "That library is not in the list");
    const libraries = this.#host.libraries;

    const connected = await RemoteClient.connect(entry.origin, await libraries.token(key));
    if (!connected.ok) return connected;
    const client = connected.value;
    const hello = await client.hello();
    if (!hello.ok) return hello;
    const mismatch = this.#mismatch(entry.origin, hello.value.build);
    if (mismatch !== undefined) return { ok: false, problem: mismatch };
    if (hello.value.library?.id !== entry.libraryId) {
      return problem(
        "not_shared",
        hello.value.library === null
          ? `${hostOf(entry.origin)} is not sharing ${entry.name} now`
          : `${hostOf(entry.origin)} is sharing ${hello.value.library.name} now, not ${entry.name}`,
      );
    }

    if (password !== undefined) {
      const paired = await client.pair(password, this.#host.device);
      if (!paired.ok) return paired;
      await libraries.setToken(key, paired.value);
    }
    if (client.token === null) return passwordRequired(entry.name);

    const current = await client.request({ type: "library:current" });
    if (!current.ok) {
      if (current.problem.code !== "not_paired") return current;
      // Unpaired since, or the password changed (RR-7): asked for again.
      await libraries.setToken(key, null);
      return passwordRequired(entry.name);
    }
    if (!isSummary(current.value))
      return problem("not_shared", `${entry.name} is not open there now`);

    await libraries.opened(key, current.value.name);
    const opened = { ...entry, name: current.value.name };
    const { stop, ready } = this.#listen(opened, client);
    this.#session = { entry: opened, client, stopEvents: stop };
    // Listening before the window draws: a thumbnail it asks for is announced
    // on the stream, and one drawn before the stream opened would be announced
    // to nobody and stay missing. A stream slow to open does not hold the
    // window for longer than a moment; it says so when it does open.
    await Promise.race([ready, new Promise((resolve) => setTimeout(resolve, STREAM_WAIT_MS))]);
    log.info("opened a library on another machine", { origin: entry.origin });
    return { ok: true, value: this.#decorate(current.value, opened) };
  }

  /** Lets go of the library on the other machine. The other machine keeps it open. */
  close(): void {
    const session = this.#session;
    if (session === undefined) return;
    this.#session = undefined;
    session.stopEvents();
    void this.#clearHandoffs();
  }

  /** A request, as the other machine's engine answers it. */
  async request(request: Request): Promise<Outcome<unknown>> {
    const session = this.#session;
    if (session === undefined) return problem("remote", "No library on another machine is open");
    const answer = await session.client.request(request);
    if (answer.ok && request.type === "library:current" && isSummary(answer.value)) {
      return { ok: true, value: this.#decorate(answer.value, session.entry) };
    }
    if (!answer.ok && answer.problem.code === "not_paired") this.#lost(session, true);
    return answer;
  }

  /** `roost://`, answered from the other machine's `/bytes/`. */
  bytes(request: globalThis.Request): Promise<globalThis.Response> {
    const session = this.#session;
    return session === undefined
      ? Promise.resolve(new Response(null, { status: 404 }))
      : session.client.bytes(request);
  }

  /** The recent list with the libraries on other machines in it, in one order. */
  async recent(local: readonly WireRecentLibrary[]): Promise<WireRecentLibrary[]> {
    const remote = (await this.#host.libraries.list()).map(
      (entry): WireRecentLibrary => ({
        root: entry.key,
        name: entry.name,
        id: entry.libraryId,
        openedAt: entry.openedAt,
        pinned: entry.pinned,
        // Not asked over the network to draw a list: opening it says.
        available: true,
        remote: hostOf(entry.origin),
      }),
    );
    return [...local, ...remote].sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.openedAt - a.openedAt,
    );
  }

  /**
   * Downloads the selection into a directory of this session's own, for the
   * clipboard or a drag (ADR-0074 §3.5): named as the library names them, or
   * by id as *Copy and drag by name* says. Each kind keeps its latest set.
   */
  async handOut(ids: readonly AssetId[], byName: boolean, kind: HandoffKind): Promise<string[]> {
    const session = this.#session;
    if (session === undefined) return [];
    const directory = join(await this.#handoffDirectory(), handoffName(kind));
    await mkdir(directory, { recursive: true });
    const files: string[] = [];
    const taken = new Set<string>();
    for (const id of ids) {
      const detail = await this.#detail(session, id);
      if (detail === undefined) continue;
      const name = unique(fileNameFor(byName ? detail.name : id, detail.ext), taken);
      const path = join(directory, name);
      if (await session.client.download(id, path)) files.push(path);
      else await rm(path, { force: true });
    }
    if (files.length > 0) {
      const previous = this.#lastHandoff.get(kind);
      this.#lastHandoff.set(kind, directory);
      if (previous !== undefined) await rm(previous, { recursive: true, force: true });
    } else {
      await rm(directory, { recursive: true, force: true });
    }
    return files;
  }

  /**
   * **Export…** from a library on another machine (ADR-0074 §3.5): each file
   * downloaded into the folder chosen here, under the name the library shows,
   * and given a number when that name is taken, as an export here is.
   */
  async exportTo(ids: readonly AssetId[], destination: string): Promise<WireExportReport> {
    const report = { exported: 0, renamed: 0, missing: 0, failed: 0 };
    const session = this.#session;
    if (session === undefined) return { ...report, missing: ids.length };
    await mkdir(destination, { recursive: true });
    for (const id of ids) {
      const detail = await this.#detail(session, id);
      if (detail === undefined) {
        report.missing += 1;
        continue;
      }
      const wanted = fileNameFor(detail.name, detail.ext);
      const name = await freeName(destination, wanted);
      const path = join(destination, name);
      if (await session.client.download(id, path)) {
        report.exported += 1;
        if (name !== wanted) report.renamed += 1;
      } else {
        await rm(path, { force: true });
        report.failed += 1;
      }
    }
    return report;
  }

  /** One asset's file here for a moment, for a decoder; removed afterwards. */
  async withFile<T>(
    id: AssetId,
    use: (path: string, ext: string) => Promise<T>,
  ): Promise<T | undefined> {
    const session = this.#session;
    if (session === undefined) return undefined;
    const detail = await this.#detail(session, id);
    if (detail === undefined) return undefined;
    const directory = await mkdtemp(join(await this.#handoffDirectory(), "still-"));
    try {
      const path = join(directory, fileNameFor(id, detail.ext));
      return (await session.client.download(id, path)) ? await use(path, detail.ext) : undefined;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  /** A stored thumbnail's bytes, for what a drag shows under the pointer. */
  thumbnail(id: AssetId, size: number): Promise<Buffer | undefined> {
    return this.#session?.client.thumbnail(id, size) ?? Promise.resolve(undefined);
  }

  /** Removes what this session handed out. For a quit. */
  async dispose(): Promise<void> {
    this.close();
    await this.#clearHandoffs();
  }

  #listen(entry: RemoteEntry, client: RemoteClient): { stop: () => void; ready: Promise<void> } {
    let opened: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const stop = client.events({
      opened: () => opened(),
      event: (event) => {
        const session = this.#session;
        if (session?.client !== client) return;
        if (event.type === "library:lost") return this.#lost(session, false);
        if (event.type === "library:renamed") {
          void this.#host.libraries.opened(entry.key, event.name);
          this.#host.broadcast({ ...event, root: entry.key });
          return;
        }
        this.#host.broadcast(event);
      },
      state: (state) => {
        if (this.#session?.client === client) {
          this.#host.broadcast({ type: "remote:connection", state });
        }
      },
      ended: (why) => {
        const session = this.#session;
        if (session?.client === client) this.#lost(session, why === "not_paired");
      },
    });
    return { stop, ready };
  }

  /** The other machine closed it, or let this one go: the window goes back to the picker. */
  #lost(session: Session, unpaired: boolean): void {
    if (this.#session !== session) return;
    this.close();
    if (unpaired) void this.#host.libraries.setToken(session.entry.key, null);
    log.info("a library on another machine went", { unpaired });
    this.#host.broadcast({
      type: "library:lost",
      root: session.entry.key,
      name: session.entry.name,
      movedTo: null,
      movedName: null,
    });
  }

  #decorate(summary: LibrarySummary, entry: RemoteEntry): LibrarySummary {
    return { ...summary, root: entry.key, remote: hostOf(entry.origin) };
  }

  #mismatch(origin: string, build: string): WireProblem | undefined {
    if (build === this.#host.build) return undefined;
    return {
      code: "remote_build_mismatch",
      message: `This Roost is ${this.#host.build} and the one on ${hostOf(origin)} is ${build}; update them to the same build to open its library`,
      detail: { here: this.#host.build, there: build },
    };
  }

  async #detail(session: Session, id: AssetId): Promise<WireAssetDetail | undefined> {
    const answer = await session.client.request({ type: "asset:detail", id });
    return answer.ok && isDetail(answer.value) ? answer.value : undefined;
  }

  #handoffDirectory(): Promise<string> {
    this.#handoffs ??= mkdtemp(join(tmpdir(), "roost-remote-"));
    return this.#handoffs;
  }

  async #clearHandoffs(): Promise<void> {
    const handoffs = this.#handoffs;
    this.#handoffs = undefined;
    this.#lastHandoff.clear();
    if (handoffs !== undefined) await rm(await handoffs, { recursive: true, force: true });
  }
}

/** `192.168.1.20:7387`, as a person reads an origin. */
export function hostOf(origin: string): string {
  return origin.replace(/^http:\/\//, "");
}

/** `name`, or `name (1)` and on, whichever is not in `directory` yet. */
async function freeName(directory: string, name: string): Promise<string> {
  const taken = new Set<string>();
  for (;;) {
    const candidate = unique(name, taken);
    try {
      await access(join(directory, candidate));
    } catch {
      return candidate;
    }
  }
}

function unique(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let candidate = name;
  for (let attempt = 1; taken.has(candidate); attempt += 1)
    candidate = `${stem} (${attempt})${ext}`;
  taken.add(candidate);
  return candidate;
}

function problem(code: string, message: string): Outcome<never> {
  return { ok: false, problem: { code, message, detail: {} } };
}

function passwordRequired(name: string): Outcome<never> {
  return problem("password_required", `${name} asks for its password`);
}

function isSummary(value: unknown): value is LibrarySummary {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "root") === "string" &&
    typeof Reflect.get(value, "name") === "string" &&
    typeof Reflect.get(value, "id") === "string"
  );
}

function isDetail(value: unknown): value is WireAssetDetail {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "name") === "string" &&
    typeof Reflect.get(value, "ext") === "string"
  );
}
