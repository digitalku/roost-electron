import { rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  Event,
  ImportSubject,
  Outcome,
  Request,
  RequestType,
  Take,
  ThumbnailSource,
  WireAbout,
  WireImportReport,
  WirePasted,
  WireReceived,
  WireRemoteStatus,
  WireSettings,
  WireThumbnailChosen,
} from "@roost/contract";
import { checkRequest, type WireRecentLibrary } from "@roost/contract";
import {
  type AssetId,
  type ClosableSink,
  fileSink,
  filterSink,
  type HandoffKind,
  isAssetId,
  isLogLevel,
  type LogLevel,
  logger,
  setLogLevel,
  setSink,
  stateDir,
  stderrSink,
  teeSink,
} from "@roost/core";
import { extensionsOfKind, formatFromExtension, SUBTITLE_EXTENSIONS } from "@roost/media/serving";
import {
  DEFAULT_REMOTE_PORT,
  isRemoteKey,
  LibrarySharing,
  RemoteLibraries,
  type SharedLibrary,
  type TokenSeal,
} from "@roost/server";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  protocol,
  safeStorage,
  shell,
  type WebContents,
} from "electron";
import { AssetServer, DRAG_THUMBNAIL_SOURCE } from "./assets.js";
import { isHttpUrl, pastedName, pathsFromUriList } from "./clipboard.js";
import { Engine, EngineGoneError, EngineProblem } from "./engine.js";
import { isolateFontCache } from "./fonts.js";
import { KEPT_HERE, RemoteWindow } from "./remote.js";
import { ROOST_SCHEME, ROOST_SCHEME_PRIVILEGES } from "./security.js";
import { createWindow, installApplicationMenu } from "./window.js";

/**
 * Electron main: the window, the route to the engine, and nothing else.
 *
 * `ARCHITECTURE.md` invariant 4 applies here as much as to the CLI — a handler
 * is validate → call service → return. Anything longer belongs in the engine,
 * which is where `@roost/library` lives.
 */

/**
 * The file gets everything; the terminal gets what someone watching it wants.
 *
 * One threshold decides what is formatted at all, and a filter per destination
 * decides where it goes. `ROOST_LOG` raises the terminal's level; the file is
 * always at debug, because it is read *after* the thing it would explain. The
 * engine installs the same pair for itself — it is a separate process, and a
 * sink is a binary's job.
 */
const requested = process.env["ROOST_LOG"] ?? "";
const terminalLevel: LogLevel = isLogLevel(requested) ? requested : "warn";
const logFile: ClosableSink = fileSink();
setLogLevel("debug");
setSink(teeSink(logFile, filterSink(terminalLevel, stderrSink())));

const log = logger("main");

// Before anything asks Chromium for a font, and after the sink, so a failure
// to isolate the cache is written down rather than lost.
isolateFontCache();

/** Channel names. One for calls, one for what the engine says unprompted. */
const REQUEST_CHANNEL = "roost:request";
const EVENT_CHANNEL = "roost:event";

/**
 * Serves `roost://`, and must be told which library to serve.
 *
 * The scheme has to be declared before the app is ready — after that, Chromium
 * has already decided what `roost:` is — so this happens at module scope rather
 * than inside `whenReady`.
 */
const assets = new AssetServer();

/**
 * The open library shared on the local network, for a phone (ADR-0072).
 *
 * Made once the engine is, because a phone's requests go to it. It listens only
 * while a library is open, has a password, and has its box ticked, so a window
 * that never ticks it opens no socket (invariant 7).
 */
let sharing: LibrarySharing | undefined;

/** This build, as `hello` says it and as another machine's must match (ADR-0074 §3.7). */
const BUILD = app.isPackaged ? app.getVersion() : "unpackaged";

/**
 * A device token sealed by the desktop's keyring (ADR-0074 §3.2), and not kept
 * at all where Electron has only its plain-text fallback, which on Linux is
 * what it uses when there is no Secret Service or KWallet to ask.
 */
const tokenSeal: TokenSeal = {
  seal: (token) => (keyringUsable() ? safeStorage.encryptString(token).toString("hex") : null),
  open: (sealed) => {
    try {
      return keyringUsable() ? safeStorage.decryptString(Buffer.from(sealed, "hex")) : null;
    } catch {
      return null;
    }
  },
};

function keyringUsable(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  return process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text";
}

/** The library open on another machine, when one is (ADR-0074). */
const remoteWindow = new RemoteWindow({
  build: BUILD,
  device: hostname(),
  libraries: new RemoteLibraries(stateDir(), tokenSeal),
  broadcast: (event) => broadcast(event),
});
protocol.registerSchemesAsPrivileged([
  { scheme: ROOST_SCHEME, privileges: { ...ROOST_SCHEME_PRIVILEGES } },
]);

/*
 * Run as `electron main.js`, the application is named after Electron, and so
 * is Chromium's profile: `~/.config/Electron`, shared with any other unnamed
 * Electron. Named before the lock below, because the lock lives in the profile.
 */
app.setName("Roost");

/*
 * A file dragged out of the window is offered to GNOME's file manager, and
 * every other GTK 4 or portal-aware application, through the desktop's
 * file-transfer portal (ADR-0034 §4). Chromium advertises that format on
 * Wayland whatever this switch says, and **fills it only when the feature is
 * on** — which in Electron 43 it is not. GNOME Files took the empty format,
 * refused the drop, and never told the compositor, so the drag never ended
 * and the window could not quit; the `text/uri-list` it skipped was the one
 * Dolphin used, which is why it worked under KDE. Reported 2026-11-23 on Ubuntu,
 * and tried in a window with the switch on: the file landed, the drag finished.
 * Before `ready`, because Chromium reads its features once, at start-up.
 */
if (process.platform === "linux")
  app.commandLine.appendSwitch("enable-features", "XdgFileTransferPortal");

/**
 * A second launch raises the first window rather than opening a second one.
 *
 * Two windows would each mint folder ids from their own view of the index, and
 * the journal — the source of truth — would carry both (`library.ts`). The
 * engine's exclusive lock would refuse the second one anyway; this makes the
 * refusal a raised window instead of an error dialog.
 */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const engine = new Engine((event) => {
    // The engine has closed a library whose folder left its path, so the
    // connection here points at a directory that is not where it was
    // (ADR-0056 §3.4).
    if (event.type === "library:lost") {
      assets.detach();
      void sharing?.follow(undefined);
    }
    broadcast(event);
    sharing?.emit(event);
  });
  sharing = new LibrarySharing(
    {
      build: BUILD,
      // The phone's requests take the window's path to the engine, after the
      // same `checkRequest` and an allowlist of their own (ADR-0072 §3.6).
      answer: async (request) => {
        try {
          return { ok: true, value: await engine.request(request) };
        } catch (error) {
          if (error instanceof EngineProblem || error instanceof EngineGoneError) {
            return { ok: false, problem: error.problem };
          }
          return { ok: false, problem: { code: "remote", message: "request failed", detail: {} } };
        }
      },
      bytes: (request) => assets.handle(request),
      checkPassword: async (password) =>
        (await engine.request({ type: "library:checkPassword", password })) === true,
      receive: async (path, folder) => {
        try {
          const value = await engine.request({ type: "import:received", path, folder });
          if (!isReceived(value)) throw new Error("import:received answered with no asset");
          return { ok: true, value };
        } catch (error) {
          if (error instanceof EngineProblem || error instanceof EngineGoneError) {
            return { ok: false, problem: error.problem };
          }
          return { ok: false, problem: { code: "remote", message: "request failed", detail: {} } };
        }
      },
    },
    { stateDir: stateDir(), port: remotePort() },
  );
  app.on("second-instance", () => {
    const [existing] = BrowserWindow.getAllWindows();
    if (existing === undefined) return;
    if (existing.isMinimized()) existing.restore();
    existing.focus();
  });

  app.whenReady().then(() => {
    // Started before the window rather than after: its cost then overlaps
    // Chromium's, which is the only part of cold start this can influence
    // (ADR-0006).
    engine.start();
    protocol.handle(ROOST_SCHEME, (request) =>
      remoteWindow.isOpen ? remoteWindow.bytes(request) : assets.handle(request),
    );
    ipcMain.handle(REQUEST_CHANNEL, (source, payload: unknown) =>
      route(engine, payload, source.sender),
    );
    // Before the first window: Electron installs its default menu when one is
    // created, and replacing it afterwards would flash the menu it replaces.
    installApplicationMenu();
    createWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }, fatal);

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
      return;
    }
    // A Mac application outlives its windows; the engine need not, and the
    // next request starts it again.
    void engine.stop();
    assets.detach();
  });

  // The engine holds the library's lock and its buffered journal, so the
  // process does not leave until it has closed them — **whichever way the quit
  // began**: the last window closing, *Quit* in the menu, or a second launch.
  // `window-all-closed` is not emitted for an `app.quit()`, which is why this
  // is here rather than there (ADR-0069).
  let engineStopped = false;
  app.on("will-quit", (event) => {
    if (!engineStopped) {
      event.preventDefault();
      // The phones first: a request arriving while the engine stops would be
      // answered with the engine gone.
      void Promise.all([sharing?.stop(), remoteWindow.dispose()])
        .catch(() => undefined)
        .then(() => engine.stop())
        .finally(() => {
          engineStopped = true;
          // The read-only connection is main's, not the engine's, so stopping
          // the engine does not close it.
          assets.detach();
          app.quit();
        });
      return;
    }
    // The log file holds a descriptor, and JavaScript has no destructor — the
    // fourth place in this codebase where that becomes part of an API.
    logFile.close();
  });
}

/**
 * Validates one request from the renderer, then forwards it.
 *
 * The renderer is the process this build assumes may be compromised, so what
 * arrives here is checked before it goes anywhere near the engine — and checked
 * again by the engine, which is the boundary that matters.
 */
async function route(engine: Engine, payload: unknown, sender: WebContents): Promise<unknown> {
  const checked = checkRequest(payload);
  if (!checked.ok) {
    log.warn("rejected a request from the renderer", { reason: checked.reason });
    // The renderer gets a code and nothing else. A validation reason names
    // engine internals, and that is the half of this it must not learn.
    return { ok: false, problem: { code: "remote", message: "invalid request", detail: {} } };
  }

  const request: Request = checked.value;
  // Main's own question for a phone pairing (ADR-0072 §3.5). A window has
  // nothing to pair, and a password checked from one is a password guessed.
  if (request.type === "library:checkPassword") {
    log.warn("refused a password check from a window");
    return { ok: false, problem: { code: "remote", message: "invalid request", detail: {} } };
  }
  // Main's own as well: the file a phone sent, from where main staged it
  // (ADR-0073 §3.5). From a window it would be an import of any path at all
  // with the window's own import nowhere to be seen.
  if (request.type === "import:received") {
    log.warn("refused a received file from a window");
    return { ok: false, problem: { code: "remote", message: "invalid request", detail: {} } };
  }
  // Which requests a window made, and in what order, is the first thing anyone
  // debugging this path wants. The payload is not logged: it holds paths.
  log.debug("request", { type: request.type });
  try {
    const elsewhere = await routeRemote(engine, request, sender);
    if (elsewhere !== undefined) return elsewhere;
    if (ANSWERED_HERE.has(request.type)) {
      return { ok: true, value: await answerHere(engine, request, sender) };
    }
    // Let go before the folder moves, not after: a rename under an open
    // descriptor is refused on Windows (ADR-0056 §3.2).
    if (request.type === "library:rename") assets.detach();
    const value = await engine.request(request);
    followLibrary(request, value);
    return { ok: true, value };
  } catch (error) {
    // A rename that failed has opened the library again where it was.
    if (request.type === "library:rename") void reattach(engine);
    if (error instanceof EngineProblem || error instanceof EngineGoneError) {
      return { ok: false, problem: error.problem };
    }
    log.error("request failed in main", { request: request.type });
    return { ok: false, problem: { code: "remote", message: "request failed", detail: {} } };
  }
}

/**
 * A library on another machine (ADR-0074 §3.1): opening one, the recent list
 * that holds them, and every request while one is open. `undefined` hands the
 * request on to this machine's own route.
 */
async function routeRemote(
  engine: Engine,
  request: Request,
  sender: WebContents,
): Promise<Outcome<unknown> | undefined> {
  if (request.type === "remote:find") return remoteWindow.find(request.address);
  if (request.type === "library:open" && isRemoteKey(request.path)) {
    // One library at a time (ADR-0020): this machine's goes first.
    await engine.request({ type: "library:close" }).catch(() => null);
    assets.detach();
    void sharing?.follow(undefined);
    return remoteWindow.open(request.path, request.password);
  }
  if (
    request.type === "recent:list" ||
    request.type === "recent:forget" ||
    request.type === "recent:pin"
  ) {
    return { ok: true, value: await recentEverywhere(engine, request) };
  }
  if (!remoteWindow.isOpen) return undefined;

  if (request.type === "library:close") {
    remoteWindow.close();
    return { ok: true, value: null };
  }
  if (request.type === "library:open" || request.type === "library:create") {
    remoteWindow.close();
    return undefined;
  }
  if (KEPT_HERE.has(request.type)) return undefined;
  const refused = remoteWindow.refusal(request.type);
  if (refused !== undefined) return { ok: false, problem: refused };

  // What hands a file to the desktop downloads it first (ADR-0074 §3.5).
  const source = remoteSource();
  if (request.type === "handoff:cost") return { ok: true, value: "copies" };
  if (request.type === "asset:copyFiles")
    return { ok: true, value: await copyFiles(source, request.ids) };
  if (request.type === "asset:copyImage")
    return { ok: true, value: await copyImage(source, request.id) };
  if (request.type === "asset:dragOut") {
    return { ok: true, value: await dragOut(source, request.ids, sender) };
  }
  if (request.type === "assets:export") {
    const ids = request.ids.filter(isAssetId);
    return { ok: true, value: await remoteWindow.exportTo(ids, request.destination) };
  }
  return remoteWindow.request(request);
}

/** The recent list, this machine's libraries and other machines' in one order. */
async function recentEverywhere(engine: Engine, request: Request): Promise<WireRecentLibrary[]> {
  const libraries = remoteWindow.libraries;
  let local: unknown;
  if (
    (request.type === "recent:forget" || request.type === "recent:pin") &&
    isRemoteKey(request.root)
  ) {
    if (request.type === "recent:forget") await libraries.forget(request.root);
    else await libraries.pin(request.root, request.pinned);
    local = await engine.request({ type: "recent:list" });
  } else {
    local = await engine.request(request);
  }
  return remoteWindow.recent(Array.isArray(local) ? (local as WireRecentLibrary[]) : []);
}

/**
 * Where a handed-out file comes from: this machine's library, or a download
 * from the other one. The gestures are the same either way.
 */
interface HandOutSource {
  handOut(ids: readonly AssetId[], kind: HandoffKind): Promise<string[]>;
  dragPicture(id: AssetId): Promise<Buffer | undefined>;
  still(id: AssetId): Promise<Buffer | undefined>;
}

function localSource(engine: Engine): HandOutSource {
  return {
    handOut: async (ids, kind) => assets.handOut(ids, await handOutByName(engine), kind),
    dragPicture: (id) => assets.dragPicture(id),
    still: (id) => assets.still(id),
  };
}

function remoteSource(): HandOutSource {
  return {
    handOut: async (ids, kind) => {
      const settings = await remoteWindow.request({ type: "settings:read" });
      const byName = settings.ok ? (settings.value as WireSettings).handOutByName : true;
      return remoteWindow.handOut(ids, byName, kind);
    },
    dragPicture: async (id) =>
      assets.dragPictureOf(await remoteWindow.thumbnail(id, DRAG_THUMBNAIL_SOURCE)),
    still: async (id) => {
      try {
        const { renderStill } = await import("@roost/media");
        return await remoteWindow.withFile(id, (path, ext) =>
          renderStill(path, formatFromExtension(ext)),
        );
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * Keeps the byte server pointed at whichever library the engine just opened.
 *
 * Main learns this from the engine's *reply* rather than from an event, because
 * the reply is what carries the root and because the ordering then needs no
 * thought: the renderer cannot have asked for a thumbnail before it knows a
 * library is open, and it knows that from this same reply.
 */
function followLibrary(request: Request, value: unknown): void {
  if (request.type === "library:close") {
    assets.detach();
    void sharing?.follow(undefined);
    return;
  }
  // A password set or removed decides whether the library can be shared at
  // all (ADR-0072 §3.5); nothing else about it moved.
  if (request.type === "library:setPassword") {
    void sharing?.follow(sharedFrom(value));
    return;
  }
  if (
    request.type !== "library:open" &&
    request.type !== "library:create" &&
    request.type !== "library:rename"
  ) {
    return;
  }
  void sharing?.follow(sharedFrom(value));

  const root = isSummary(value) ? value.root : undefined;
  if (root === undefined) return;
  try {
    assets.attach(root);
  } catch (error) {
    // A library the engine opened but whose index main cannot read is a broken
    // library, not a broken request. The window works; thumbnails 404.
    log.error("could not open the index for serving bytes", {
      message: error instanceof Error ? error.message : "unknown",
    });
  }
}

/** Points the byte server at whatever the engine holds now, if anything. */
async function reattach(engine: Engine): Promise<void> {
  const current = await engine.request({ type: "library:current" }).catch(() => null);
  if (isSummary(current)) followLibrary({ type: "library:open", path: current.root }, current);
}

/** What sharing needs of a library summary, or `undefined` when it is not one. */
function sharedFrom(value: unknown): SharedLibrary | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const root = Reflect.get(value, "root");
  const id = Reflect.get(value, "id");
  const name = Reflect.get(value, "name");
  const hasPassword = Reflect.get(value, "hasPassword");
  if (typeof root !== "string" || typeof id !== "string" || typeof name !== "string") {
    return undefined;
  }
  return { root, id, name, hasPassword: hasPassword === true };
}

/**
 * The port phones reach. `ROOST_REMOTE_PORT` moves it, for the window checks
 * and for a machine where something else has 7387 (ADR-0072 §3.7).
 */
function remotePort(): number {
  const given = Number(process.env.ROOST_REMOTE_PORT);
  return Number.isInteger(given) && given > 0 && given < 65536 ? given : DEFAULT_REMOTE_PORT;
}

/** Sharing's status, for the window's dialog; a window with no engine yet shares nothing. */
async function remote(request: Request): Promise<WireRemoteStatus> {
  if (sharing === undefined) {
    return {
      sharing: false,
      listening: false,
      hasPassword: false,
      port: remotePort(),
      addresses: [],
      problem: null,
      devices: [],
    };
  }
  if (request.type === "remote:share") return sharing.share(request.on);
  if (request.type === "remote:revoke") return sharing.revoke(request.device);
  return sharing.status();
}

function isSummary(value: unknown): value is { root: string } {
  return (
    typeof value === "object" && value !== null && typeof Reflect.get(value, "root") === "string"
  );
}

/**
 * The requests main answers itself.
 *
 * A dialog belongs to a window and the engine has none, so these cannot be
 * forwarded. They are still requests rather than a second channel, because the
 * renderer having exactly one way to ask for anything is worth more than the
 * tidiness of main holding no handlers at all.
 */
const ANSWERED_HERE: ReadonlySet<RequestType> = new Set([
  "dialog:openLibrary",
  "dialog:chooseLocation",
  "dialog:chooseImport",
  "dialog:chooseSubtitle",
  "dialog:chooseEagle",
  "asset:openExternally",
  "asset:reveal",
  "asset:copyPath",
  "asset:copyFiles",
  "asset:copyImage",
  "asset:dragOut",
  "asset:thumbnail",
  "handoff:cost",
  "clipboard:paste",
  "clipboard:copyText",
  "link:open",
  // The window has no menu bar on Linux or Windows (ADR-0028), so Quit arrives
  // as a request like everything else the renderer can ask for.
  "app:quit",
  "app:about",
  // The listener for phones is main's (ADR-0072 §3.2).
  "remote:status",
  "remote:share",
  "remote:revoke",
]);

async function answerHere(
  engine: Engine,
  request: Request,
  sender: WebContents,
): Promise<
  | string
  | number
  | boolean
  | readonly string[]
  | WirePasted
  | WireAbout
  | WireThumbnailChosen
  | WireRemoteStatus
  | null
> {
  if (
    request.type === "remote:status" ||
    request.type === "remote:share" ||
    request.type === "remote:revoke"
  ) {
    return remote(request);
  }
  if (request.type === "asset:openExternally") return openExternally(request.id);
  if (request.type === "asset:reveal") return reveal(request.id);
  if (request.type === "asset:copyPath") return copyPaths(request.ids);
  if (request.type === "asset:copyFiles") return copyFiles(localSource(engine), request.ids);
  if (request.type === "asset:copyImage") return copyImage(localSource(engine), request.id);
  if (request.type === "asset:dragOut") return dragOut(localSource(engine), request.ids, sender);
  if (request.type === "handoff:cost") return assets.handoffCost();
  if (request.type === "clipboard:paste") return paste(engine, request.take, request.folder);
  if (request.type === "asset:thumbnail") return chooseThumbnail(engine, request.ids, request.from);
  if (request.type === "clipboard:copyText") {
    clipboard.writeText(request.text);
    return true;
  }
  if (request.type === "link:open") return openLink(request.url);
  if (request.type === "app:about") return about();
  if (request.type === "app:quit") {
    // `quit` rather than `exit`: it closes the window, and closing the window is
    // what stops the engine, flushes the journal, and releases the lock.
    app.quit();
    return null;
  }
  if (request.type === "dialog:chooseImport") return chooseImport(request.what);
  if (request.type === "dialog:chooseSubtitle") return chooseSubtitle();
  if (request.type === "dialog:chooseEagle") return chooseEagle();

  const forOpening = request.type === "dialog:openLibrary";

  const options = {
    title: forOpening ? "Open library" : "Choose a location",
    buttonLabel: forOpening ? "Open" : "Choose",
    // `createDirectory` only where a new library is going: on the open side it
    // offers to make a folder that could not be a library yet.
    properties: forOpening
      ? (["openDirectory"] as const)
      : (["openDirectory", "createDirectory"] as const),
    defaultPath: app.getPath("pictures"),
  };

  // Attached to the window, so it is modal to Roost rather than to the desktop.
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const chosen =
    parent === undefined
      ? await dialog.showOpenDialog({ ...options, properties: [...options.properties] })
      : await dialog.showOpenDialog(parent, { ...options, properties: [...options.properties] });

  // Cancelling is an outcome, not a failure: the renderer shows what it had.
  if (chosen.canceled) return null;
  return chosen.filePaths[0] ?? null;
}

/**
 * What to import: either files or folders, never one dialog offering both.
 *
 * It was both at once — `openFile` and `openDirectory` together — on the
 * reasoning that "import this folder and those three loose files" is one
 * gesture. It is not one *dialog*: given both properties, GTK, macOS and
 * Windows all draw the file chooser and merely permit a directory to be
 * selected in it, so picking a folder meant navigating to its **parent** and
 * clicking it there — the one view that does not show what is inside it. The
 * `Add` menu asks which was meant first (`UI_SPEC.md` §1), which costs a menu
 * item and buys a chooser that behaves.
 *
 * Multi-selection either way: three folders is as ordinary as three files.
 */
async function chooseImport(what: ImportSubject): Promise<readonly string[] | null> {
  const folders = what === "folders";
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const options = {
    title: folders ? "Import folder" : "Import files",
    buttonLabel: "Import",
    properties: folders
      ? (["openDirectory", "multiSelections"] as const)
      : (["openFile", "multiSelections"] as const),
    defaultPath: app.getPath("pictures"),
  };

  const chosen =
    parent === undefined
      ? await dialog.showOpenDialog({ ...options, properties: [...options.properties] })
      : await dialog.showOpenDialog(parent, { ...options, properties: [...options.properties] });

  // Cancelling is an outcome, not a failure.
  return chosen.canceled || chosen.filePaths.length === 0 ? null : chosen.filePaths;
}

/**
 * The chooser for **Add subtitle…** (ADR-0025).
 *
 * Files only, and filtered. {@link chooseImport} offers folders because
 * importing a folder is the ordinary gesture; attaching a caption track is not,
 * and a chooser that lets somebody pick a directory for it is offering
 * something the caller has no use for.
 *
 * The filter is the same list the import heuristic looks for, from
 * `@roost/media` — two copies would eventually disagree about `.ssa`. "All
 * files" stays available underneath it, because a filter is a convenience and
 * refusing a correctly-named file nobody expected would not be.
 *
 * Opens in Downloads rather than Pictures: a subtitle almost always arrives
 * that way, and Pictures is where a library's assets come from.
 */
/**
 * The chooser for **Import from Eagle…** (ADR-0032).
 *
 * One directory, and only one: an Eagle library is a whole thing with a folder
 * tree and a tag vocabulary of its own, so two of them at once would raise
 * which tree the folders belong to. {@link chooseImport} takes several because
 * three folders of pictures is as ordinary as three pictures.
 *
 * `openDirectory` without `createDirectory`, since the answer has to be a
 * library that already exists, and no filter: `.library` is a directory rather
 * than an extension, and a chooser cannot filter on one.
 */
async function chooseEagle(): Promise<string | null> {
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const options = {
    title: "Choose an Eagle library",
    buttonLabel: "Choose",
    properties: ["openDirectory"] as const,
    defaultPath: app.getPath("pictures"),
  };

  const chosen =
    parent === undefined
      ? await dialog.showOpenDialog({ ...options, properties: [...options.properties] })
      : await dialog.showOpenDialog(parent, { ...options, properties: [...options.properties] });

  const [first] = chosen.filePaths;
  return chosen.canceled || first === undefined ? null : first;
}

async function chooseSubtitle(): Promise<readonly string[] | null> {
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const options = {
    title: "Add subtitle",
    buttonLabel: "Add",
    properties: ["openFile", "multiSelections"] as const,
    filters: [
      { name: "Subtitles", extensions: [...SUBTITLE_EXTENSIONS] },
      { name: "All files", extensions: ["*"] },
    ],
    defaultPath: app.getPath("downloads"),
  };

  const chosen =
    parent === undefined
      ? await dialog.showOpenDialog({ ...options, properties: [...options.properties] })
      : await dialog.showOpenDialog(parent, { ...options, properties: [...options.properties] });

  return chosen.canceled || chosen.filePaths.length === 0 ? null : chosen.filePaths;
}

/**
 * Hands an asset to whatever application the desktop associates with it.
 *
 * `shell.openPath` rather than `@roost/core`'s `openExternally`: that one
 * shells out to `xdg-open` and refuses on anything but Linux, which is right
 * for the CLI and wrong here — Electron already knows how to do this on three
 * platforms, and main is the process that has it.
 *
 * The path never reaches the renderer. It asks by hash and learns only whether
 * something opened.
 */
async function openExternally(id: string): Promise<boolean> {
  // Checked again here even though the contract already did: this is the value
  // that becomes a filesystem lookup, and it is one line.
  if (!isAssetId(id)) return false;
  const path = await assets.locate(id);
  if (path === undefined) return false;

  // `shell.openPath` resolves to "" on success and to a message on failure.
  const failure = await shell.openPath(path);
  if (failure !== "") log.warn("the desktop could not open an asset", { reason: failure });
  return failure === "";
}

/**
 * Hands a stored source URL to the desktop's browser (ADR-0030 §5).
 *
 * **`http:` and `https:` only.** The stored value is whatever the user typed
 * and Roost never argued with it, so it may be a bare hostname, a `file:` path,
 * or something that is not an address at all — and handing an arbitrary scheme
 * to the desktop's URL handler on a click is a way to run something the user
 * did not mean to run. `isHttpUrl` is the same test the clipboard uses, so the
 * two cannot drift apart about what a link is.
 *
 * **Nothing is fetched here**, which is why this does not touch invariant 7.
 * The browser that opens is the user's, with their session and their
 * extensions, and Roost learns nothing about what it found.
 */
async function openLink(url: string): Promise<boolean> {
  if (!isHttpUrl(url)) {
    log.warn("refused to open a source that is not an http(s) link", { url });
    return false;
  }
  await shell.openExternal(url);
  return true;
}

/**
 * What build this is (ADR-0038 §5.1).
 *
 * All four values are the shell's own: the two runtime versions come from
 * `process.versions`, which exists in main and deliberately does not in a
 * sandboxed renderer.
 *
 * **`isPackaged` guards the version, and it is not a nicety.** Run unpackaged,
 * `app.getVersion()` falls back to *Electron's* version — so the dialog said
 * "Version 43.4.1" the first time it was opened in a real window. An unpackaged
 * build has no version, and reporting none is what keeps a support email from
 * naming a release that was never cut.
 *
 * **The commit is only as good as what set it.** `ROOST_COMMIT` is handed in by
 * `scripts/dev.mjs` and by packaging; `electron .` by hand sets nothing, and a
 * made-up commit identifies the wrong build.
 */
function about(): WireAbout {
  const commit = process.env.ROOST_COMMIT?.trim();
  return {
    version: app.isPackaged ? app.getVersion() : null,
    commit: commit === undefined || commit === "" ? null : commit,
    electron: process.versions.electron,
    chromium: process.versions.chrome,
  };
}

/**
 * Shows an asset in the desktop's own file manager, selected.
 *
 * `shell.showItemInFolder` returns nothing and reports nothing, so the answer
 * is whether there was a file to show rather than whether a file manager
 * opened. Being honest about that is better than inventing a success.
 */
async function reveal(id: string): Promise<boolean> {
  if (!isAssetId(id)) return false;
  const path = await assets.locate(id);
  if (path === undefined) return false;
  shell.showItemInFolder(path);
  return true;
}

/**
 * Puts the selection's paths on the clipboard, one per line.
 *
 * The renderer never sees them. It asks by hash, main resolves each one, and
 * what comes back is a count-free boolean — so a path reaches the person who
 * asked for it without passing through the sandbox on the way (ADR-0008).
 *
 * Assets whose bytes are not on this machine are skipped rather than written as
 * a blank line: a clipboard with a hole in it is worse than a shorter one.
 */
async function copyPaths(idList: readonly string[]): Promise<boolean> {
  const paths: string[] = [];
  for (const id of idList) {
    if (!isAssetId(id)) continue;
    const path = await assets.locate(id);
    if (path !== undefined) paths.push(path);
  }
  if (paths.length === 0) return false;
  clipboard.writeText(paths.join("\n"));
  return true;
}

/**
 * Puts the selection on the clipboard as files (ADR-0034).
 *
 * **One format, chosen by the desktop that will read it.** Electron's clipboard
 * takes exactly one custom format at a time — `writeBuffer` clears what was
 * there, which was measured rather than assumed — and the two Linux desktops
 * disagree: GNOME's file managers paste from `x-special/gnome-copied-files`
 * and everything else reads `text/uri-list`. Roost's own paste handler below
 * reads both, which is the same disagreement seen from the other side.
 *
 * `XDG_CURRENT_DESKTOP` is the signal, and where it says nothing the
 * standard format wins.
 *
 * Named copies or the library's own files, as the library says (ADR-0034 §8).
 */
async function copyFiles(source: HandOutSource, idList: readonly string[]): Promise<number> {
  const ids = idList.filter(isAssetId);
  const files = await source.handOut(ids, "clipboard");
  if (files.length === 0) return 0;

  const uris = files.map((file) => pathToFileURL(file).href);
  if (GNOME_DESKTOPS.test(process.env["XDG_CURRENT_DESKTOP"] ?? "")) {
    // `copy` rather than `cut`: nothing here moves the library's own files.
    clipboard.writeBuffer("x-special/gnome-copied-files", Buffer.from(`copy\n${uris.join("\n")}`));
  } else {
    // CRLF, which is what the `text/uri-list` registration asks for.
    clipboard.writeBuffer("text/uri-list", Buffer.from(`${uris.join("\r\n")}\r\n`));
  }
  return files.length;
}

/**
 * Puts one asset on the clipboard as a picture.
 *
 * **On Linux the PNG goes on as it is**, under `image/png`, which is the one
 * image format Chromium itself offers there. `writeImage` puts the same single
 * format on, but only after decoding the picture into a bitmap and encoding it
 * again, and it does both on this thread. Measured against a 24-megapixel
 * photograph under KDE: `writeImage` held main for 650–720 ms, and
 * `writeBuffer` for 32 ms, with the bytes arriving unchanged at the other end.
 * Elsewhere the desktop's clipboard names its image formats differently
 * (Windows a bitmap, macOS `public.png`), so a format called `image/png` would
 * be one nothing reads, and there it goes through `writeImage`. Not measured:
 * Linux is the one platform this build is packaged for.
 *
 * Either way it replaces whatever was on the clipboard, file list included:
 * the clipboard holds one custom format at a time (ADR-0034 §3.4).
 */
async function copyImage(source: HandOutSource, id: string): Promise<boolean> {
  if (!isAssetId(id)) return false;
  const png = await source.still(id);
  if (png === undefined) return false;
  if (process.platform === "linux") clipboard.writeBuffer("image/png", png);
  else clipboard.writeImage(nativeImage.createFromBuffer(png));
  return true;
}

/**
 * Drags the selection out of the window as files (ADR-0034 §4).
 *
 * The window cancelled its own drag in `dragstart` and asked for this one, and
 * the button is still held: `startDrag` begins a drag the compositor carries,
 * which is the only kind a file manager can take a drop from. The files are
 * the ones **Copy file** hands over, so what lands in Dolphin is
 * `Sunset at the pier.png` rather than an id — unless the library has staging
 * turned off (ADR-0034 §8), when it is the library's own file, under its id.
 *
 * **`startDrag` returns when the drag ends**, dropped or abandoned. It runs a
 * nested loop, so main goes on answering the window meanwhile (measured: the
 * window's own messages arrived in the middle of a drag), and the reply to this
 * request is how the window learns it is no longer carrying anything.
 *
 * A drop back into this window arrives as `Files`, like one from the desktop.
 * The window tells the two apart by remembering what it asked for, not by
 * reading these paths back, which are copies and name nothing in the library.
 */
async function dragOut(
  source: HandOutSource,
  idList: readonly string[],
  sender: WebContents,
): Promise<number> {
  const ids = idList.filter(isAssetId);
  const [files, picture] = await Promise.all([
    source.handOut(ids, "drag"),
    ids[0] === undefined ? undefined : source.dragPicture(ids[0]),
  ]);
  const [first] = files;
  if (first === undefined) return 0;
  const icon = picture === undefined ? DRAG_ICON : nativeImage.createFromBuffer(picture);
  sender.startDrag(files.length === 1 ? { file: first, icon } : { file: first, files, icon });
  return files.length;
}

/**
 * Whether the open library hands a file out by name (ADR-0034 §8).
 *
 * Asked of the engine at the gesture rather than sent by the window, so the
 * context menu, `Ctrl+C`, the preview and a drag all follow the one setting
 * without each of them having to carry it, and a second window that changed it
 * is followed too. **By name when the answer cannot be had**: a named copy
 * costs time, the other costs a promise the library was never asked to make.
 */
async function handOutByName(engine: Engine): Promise<boolean> {
  // `settings:read` is answered with the engine's `WireSettings`. `null` is the
  // request failing — no library open, or no engine — and means the default.
  const settings = (await engine
    .request({ type: "settings:read" })
    .catch(() => null)) as WireSettings | null;
  return settings?.handOutByName ?? true;
}

/**
 * What a drag carries under the pointer before a picture can be made. A path,
 * which Electron reads at the drag, so start-up pays nothing for it.
 */
const DRAG_ICON = fileURLToPath(new URL("../../../../assets/brand/icon-64.png", import.meta.url));

/** The desktops whose file managers paste from GNOME's own format. */
const GNOME_DESKTOPS = /gnome|cinnamon|mate|unity|budgie|pantheon/i;

/**
 * What the clipboard holds, and what that deserves (ADR-0026 §5).
 *
 * Four shapes wearing one name, and main is where they are told apart: the
 * clipboard is the desktop's, the renderer has no ambient authority
 * (invariant 11), and the engine has no shell.
 *
 * **A link is not fetched.** Invariant 7 permits exactly one network
 * operation — an explicit, user-initiated import from a URL — and a fetch
 * triggered by `Ctrl+V` is what that rule exists to forbid. It comes back as a
 * URL and the window says so.
 *
 * An image is written to a temp file and imported from there, because an
 * import takes a path and because bytes do not travel to the engine either
 * (invariant 12). The temp file is ours and is removed once the import has read
 * it — originals are never moved or deleted, and this was never one.
 */
async function paste(engine: Engine, take: Take, folder: number | null): Promise<WirePasted> {
  const paths = pathsFromUriList(
    clipboard.read("text/uri-list") || clipboard.read("x-special/gnome-copied-files"),
  );
  if (paths.length > 0) return importVia(engine, paths, take, folder);

  const image = clipboard.readImage();
  if (!image.isEmpty()) {
    // PNG, because it is lossless and because the clipboard's own bitmap has no
    // format to preserve. The name is invented — `assets.name` is NOT NULL and
    // there is no name to be had — and it sorts, which a random one would not.
    const temp = join(tmpdir(), pastedName(new Date(), "png"));
    await writeFile(temp, image.toPNG());
    try {
      // Copied rather than moved: the temporary file is this function's own
      // and is deleted below either way, so the distinction is about what the
      // importer reports (RL-26) rather than about the file.
      return await importVia(engine, [temp], "copy", folder);
    } finally {
      await rm(temp, { force: true });
    }
  }

  const text = clipboard.readText().trim();
  if (text === "") return { kind: "empty" };
  return isHttpUrl(text)
    ? { kind: "url", url: text }
    : { kind: "text", text: clipboard.readText() };
}

/** The engine's answer to `import:received`, narrowed from what crossed the port. */
function isReceived(value: unknown): value is WireReceived {
  if (typeof value !== "object" || value === null) return false;
  const id: unknown = Reflect.get(value, "id");
  const duplicateOf: unknown = Reflect.get(value, "duplicateOf");
  return (
    (typeof id === "string" || id === null) &&
    (typeof duplicateOf === "string" || duplicateOf === null)
  );
}

/**
 * *Set thumbnail from clipboard* and *from file…* (ADR-0060).
 *
 * Main's half: find an image and hand the engine its path. From the clipboard
 * that is a file copied in a file manager, or a bitmap written to a temporary
 * file of main's and removed once the engine has drawn it, as a paste does. A
 * link is not fetched (invariant 7). The image is only ever read.
 */
async function chooseThumbnail(
  engine: Engine,
  ids: readonly string[],
  from: ThumbnailSource,
): Promise<WireThumbnailChosen> {
  const set = async (path: string): Promise<WireThumbnailChosen> => {
    const count = await engine.request({ type: "asset:thumbnailSet", ids, path });
    if (typeof count !== "number") throw new Error("asset:thumbnailSet answered with no count");
    return { kind: "chosen", count };
  };

  if (from === "file") {
    const path = await chooseThumbnailFile();
    return path === null ? { kind: "cancelled" } : set(path);
  }

  const paths = pathsFromUriList(
    clipboard.read("text/uri-list") || clipboard.read("x-special/gnome-copied-files"),
  );
  // The first, when several were copied: one picture is what a thumbnail is.
  const copied = paths[0];
  if (copied !== undefined) return set(copied);

  const image = clipboard.readImage();
  if (image.isEmpty()) return { kind: "empty" };
  const temp = join(tmpdir(), pastedName(new Date(), "png"));
  await writeFile(temp, image.toPNG());
  try {
    return await set(temp);
  } finally {
    await rm(temp, { force: true });
  }
}

/** The dialog behind *Set thumbnail from file…*, offering images first. */
async function chooseThumbnailFile(): Promise<string | null> {
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const options = {
    title: "Set thumbnail",
    buttonLabel: "Set thumbnail",
    properties: ["openFile"] as const,
    filters: [
      { name: "Images", extensions: extensionsOfKind("image") },
      { name: "All files", extensions: ["*"] },
    ],
    defaultPath: app.getPath("pictures"),
  };

  const chosen =
    parent === undefined
      ? await dialog.showOpenDialog({ ...options, properties: [...options.properties] })
      : await dialog.showOpenDialog(parent, { ...options, properties: [...options.properties] });

  return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
}

async function importVia(
  engine: Engine,
  paths: readonly string[],
  take: Take,
  folder: number | null,
): Promise<WirePasted> {
  // Into the folder on screen, as every other way a file arrives does
  // (ADR-0037 §2.3).
  const report = await engine.request({
    type: "import:paths",
    paths,
    take,
    tags: [],
    folder,
  });
  return { kind: "imported", report: report as WireImportReport };
}

/** Re-emits an engine event to every open window. */
function broadcast(event: Event): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(EVENT_CHANNEL, { event });
  }
}

function fatal(error: unknown): void {
  log.error("main failed to start", {
    message: error instanceof Error ? error.message : "unknown",
  });
  app.quit();
}
