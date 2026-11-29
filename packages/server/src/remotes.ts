import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { logger } from "@roost/core";

const log = logger("remote-client");

/**
 * How a device token is kept on this machine (ADR-0074 §3.2): sealed by the
 * desktop's keyring, which is Electron's `safeStorage` in the application.
 * `seal` answers `null` when there is no keyring to seal with, and the token is
 * then not remembered at all: RR-6 asks for protected storage, and a file in
 * the clear is not that.
 */
export interface TokenSeal {
  seal(token: string): string | null;
  open(sealed: string): string | null;
}

/** A library on another machine, as the picker's recent list remembers it. */
export interface RemoteEntry {
  /** What the recent list and `library:open` call it: `http://host:port/#<library id>`. */
  readonly key: string;
  /** `http://host:port`, as it was typed. */
  readonly origin: string;
  readonly libraryId: string;
  readonly name: string;
  /** Unix seconds. */
  readonly openedAt: number;
  readonly pinned: boolean;
  /** The token, sealed; `null` when it is not remembered. */
  readonly sealed: string | null;
}

/** The address of a library on another machine, as a recent row names it. */
export function remoteKey(origin: string, libraryId: string): string {
  return `${origin}/#${libraryId}`;
}

/** Whether `root` names a library on another machine rather than a folder here. */
export function isRemoteKey(root: string): boolean {
  return /^http:\/\/[^/]+\/#[^/]+$/.test(root);
}

const FILE = "libraries.json";

/**
 * The libraries on other machines this one has connected to
 * (`$XDG_STATE_HOME/roost/remote-client/`), beside the libraries it shares
 * (`remote/`). This machine's state and not any library's, as a phone's own
 * list of servers is the phone's (ADR-0072 §3.5).
 *
 * Writes are taken one at a time, so two changes in flight cannot lose one
 * another: the lesson of `writeSettings` (ADR-0028 §6).
 */
export class RemoteLibraries {
  readonly #dir: string;
  readonly #seal: TokenSeal;
  readonly #now: () => number;
  #writing: Promise<unknown> = Promise.resolve();

  constructor(stateDir: string, seal: TokenSeal, now = () => Math.floor(Date.now() / 1000)) {
    this.#dir = join(stateDir, "remote-client");
    this.#seal = seal;
    this.#now = now;
  }

  /** Pinned first, then the most recently opened, as the local list is ordered. */
  async list(): Promise<RemoteEntry[]> {
    await this.#writing.catch(() => undefined);
    return sorted(await this.#read());
  }

  async find(key: string): Promise<RemoteEntry | undefined> {
    return (await this.list()).find((entry) => entry.key === key);
  }

  /** The token for `key`, unsealed, or `null`. */
  async token(key: string): Promise<string | null> {
    const sealed = (await this.find(key))?.sealed ?? null;
    return sealed === null ? null : this.#seal.open(sealed);
  }

  /** Adds a library found at `origin`, or names it again; its token is left as it was. */
  remember(origin: string, library: { id: string; name: string }): Promise<RemoteEntry> {
    const key = remoteKey(origin, library.id);
    return this.#change((entries) => {
      const known = entries.find((entry) => entry.key === key);
      const entry: RemoteEntry = {
        key,
        origin,
        libraryId: library.id,
        name: library.name,
        openedAt: known?.openedAt ?? this.#now(),
        pinned: known?.pinned ?? false,
        sealed: known?.sealed ?? null,
      };
      return { entries: [entry, ...entries.filter((other) => other.key !== key)], result: entry };
    });
  }

  /** Marks `key` opened now, under the name the server gave it. */
  opened(key: string, name: string): Promise<void> {
    return this.#update(key, (entry) => ({ ...entry, name, openedAt: this.#now() }));
  }

  /** Keeps a token for `key`, sealed, or forgets it with `null`. */
  setToken(key: string, token: string | null): Promise<void> {
    const sealed = token === null ? null : this.#seal.seal(token);
    return this.#update(key, (entry) => ({ ...entry, sealed }));
  }

  pin(key: string, pinned: boolean): Promise<void> {
    return this.#update(key, (entry) => ({ ...entry, pinned }));
  }

  /** Forgets `key` and its token. The server keeps its device until the owner unpairs it. */
  forget(key: string): Promise<void> {
    return this.#change((entries) => ({
      entries: entries.filter((entry) => entry.key !== key),
      result: undefined,
    }));
  }

  #update(key: string, change: (entry: RemoteEntry) => RemoteEntry): Promise<void> {
    return this.#change((entries) => ({
      entries: entries.map((entry) => (entry.key === key ? change(entry) : entry)),
      result: undefined,
    }));
  }

  #change<T>(
    change: (entries: RemoteEntry[]) => { entries: RemoteEntry[]; result: T },
  ): Promise<T> {
    const next = this.#writing.then(async () => {
      const { entries, result } = change(await this.#read());
      await mkdir(this.#dir, { recursive: true });
      const path = join(this.#dir, FILE);
      const temporary = `${path}.${process.pid}.tmp`;
      await writeFile(
        temporary,
        `${JSON.stringify({ version: 1, libraries: entries }, null, 2)}\n`,
        {
          mode: 0o600,
        },
      );
      await rename(temporary, path);
      return result;
    });
    this.#writing = next.catch(() => undefined);
    return next;
  }

  async #read(): Promise<RemoteEntry[]> {
    let text: string;
    try {
      text = await readFile(join(this.#dir, FILE), "utf8");
    } catch {
      return [];
    }
    try {
      const value: unknown = JSON.parse(text);
      const libraries =
        typeof value === "object" && value !== null ? Reflect.get(value, "libraries") : undefined;
      return Array.isArray(libraries) ? libraries.filter(isEntry) : [];
    } catch {
      log.warn("the list of libraries on other machines could not be read, and starts again");
      return [];
    }
  }
}

function isEntry(value: unknown): value is RemoteEntry {
  if (typeof value !== "object" || value === null) return false;
  const sealed: unknown = Reflect.get(value, "sealed");
  return (
    typeof Reflect.get(value, "key") === "string" &&
    typeof Reflect.get(value, "origin") === "string" &&
    typeof Reflect.get(value, "libraryId") === "string" &&
    typeof Reflect.get(value, "name") === "string" &&
    typeof Reflect.get(value, "openedAt") === "number" &&
    typeof Reflect.get(value, "pinned") === "boolean" &&
    (sealed === null || typeof sealed === "string")
  );
}

function sorted(entries: readonly RemoteEntry[]): RemoteEntry[] {
  return [...entries].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.openedAt - a.openedAt,
  );
}
