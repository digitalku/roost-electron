import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { HandoffCost } from "@roost/contract";
import {
  type AssetId,
  FileStore,
  fileNameFor,
  type HandoffKind,
  handoffName,
  logger,
  makeDirectoryInside,
  pruneHandoffs,
  ReadOnlyIndex,
  reflinkSupported,
  STAGING_DIR,
  type StoredFile,
  stageFile,
  sweepStaging,
} from "@roost/core";
import { formatFromExtension, isConvertible, mediaTypeOf, toWebVtt } from "@roost/media/serving";
import { contentRange, parseRange, type Slice } from "./range.js";
import { parseRoostUrl, type Route } from "./route.js";

const log = logger("assets");

/**
 * The most a caption track may be, read whole on main's thread.
 *
 * Two megabytes is far past any subtitle — a three-hour film is tens of
 * kilobytes — and a file claiming to be one that holds more is refused rather
 * than read.
 */
const MAX_SUBTITLE_BYTES = 2 * 1024 * 1024;

/** The thumbnail a drag's picture is made from: the size every asset has. */
export const DRAG_THUMBNAIL_SOURCE = 256;

/** How large a drag's picture is, on its longer edge. Explorer's is about this. */
const DRAG_PICTURE_EDGE = 96;

/**
 * The `roost://` handler: thumbnails out of the index, files off the disk.
 *
 * Deliberately holds no reference to Electron. `protocol.handle` passes a
 * `Request` and takes a `Response`, both of which are globals here, so the
 * whole of this can be driven by a test in an ordinary Node process — which is
 * the only way any of it gets exercised, since a CI job that opens a window
 * does not exist yet (`TODO.md` §M3).
 *
 * One library is served at a time, because one window opens one library. The
 * read-only connection is opened when a library opens and closed when it does,
 * so a closed library leaves no descriptor behind and a request that arrives
 * afterwards gets a 404 rather than bytes from the previous library.
 */
export class AssetServer {
  #open: OpenLibrary | undefined;
  #swept: Promise<unknown> = Promise.resolve();
  #handoff: Promise<HandoffCost> | undefined;
  /** The decoder, once something has asked for it, for the pictures a drag shows. */
  #media: typeof import("@roost/media") | undefined;

  /** Points the handler at a library that has just been opened. */
  attach(root: string): void {
    this.detach();
    this.#open = {
      root,
      index: ReadOnlyIndex.open(root),
      // `locate` is the one door from an id to a path (invariant 2). Nothing
      // in this file joins one itself.
      storage: new FileStore(root),
    };
    log.debug("serving bytes for a library", { root });
    // Whatever a previous session handed out has been had by now (ADR-0034):
    // a clipboard reference does not survive a reboot, and a drop that was
    // still being read when the window closed has long since finished.
    this.#swept = sweepStaging(root);
    this.#handoff = undefined;
  }

  /**
   * What a named copy costs in the open library (ADR-0034 §4).
   *
   * `copies` where the probe said no **and** where it could not run: a window
   * told a drag is free that then copies a gigabyte before anything moves is
   * the mistake worth avoiding.
   */
  handoffCost(): Promise<HandoffCost> {
    const root = this.#open?.root;
    if (root === undefined) return Promise.resolve("copies");
    // Asked once per library, and probed the first time. The probe runs
    // **after** the sweep and inside `staging/`, for two reasons: the sweep
    // would otherwise delete the probe's files halfway through, and the
    // library's root holds only the paths the format names (RL-3), where
    // `staging/` is already ours.
    this.#handoff ??= this.#swept
      .then(async () => {
        const directory = join(root, STAGING_DIR);
        await makeDirectoryInside(root, directory);
        return (await reflinkSupported(directory)) === "yes" ? "free" : "copies";
      })
      .catch(() => "copies" as const);
    return this.#handoff;
  }

  /**
   * What a drag out of the window shows under the pointer: the first asset's
   * thumbnail as a PNG, or `undefined` for the application's own icon.
   *
   * **`undefined` until the decoder has loaded**, and the first call starts
   * loading it. Loading `@roost/media` costs about 180 ms, and a drag that
   * waited for it would leave the hand holding nothing for that long. So the
   * first drag of a session carries the icon and every one after it carries
   * the picture. The decoder is never loaded for a window nobody drags from.
   */
  dragPicture(id: AssetId): Promise<Buffer | undefined> {
    return this.dragPictureOf(this.#open?.index.thumbnail(id, DRAG_THUMBNAIL_SOURCE));
  }

  /** {@link dragPicture} from a thumbnail's bytes, wherever they came from (ADR-0074 §3.5). */
  async dragPictureOf(thumbnail: Buffer | undefined): Promise<Buffer | undefined> {
    const media = this.#media;
    if (media === undefined) {
      void import("@roost/media").then((loaded) => {
        this.#media = loaded;
      });
      return undefined;
    }
    if (thumbnail === undefined) return undefined;
    try {
      return await media.dragPicture(thumbnail, DRAG_PICTURE_EDGE);
    } catch {
      return undefined;
    }
  }

  detach(): void {
    this.#open?.index.close();
    this.#open = undefined;
    this.#handoff = undefined;
  }

  /**
   * Where one asset's bytes are on disk, or `undefined`.
   *
   * The other thing main needs a library for: handing a file to the desktop's
   * own handler (`CONCEPT.md` §5). It reuses this connection rather than
   * opening a second one, for the same reason ADR-0008 allows only one.
   *
   * Not a `Response`, so it is deliberately outside `handle` — a path is
   * something main acts on, never something the renderer receives.
   */
  async locate(id: AssetId): Promise<string | undefined> {
    const open = this.#open;
    if (open === undefined) return undefined;
    const found = await resolve(open, id);
    return found?.path;
  }

  /**
   * The files to hand this selection to another application as: named copies
   * when `byName`, the library's own files when not (ADR-0034 §8).
   *
   * The second is what **Copy path** already reaches, put on as files rather
   * than text. It is safe to hand over because nothing that receives it can
   * take it away: the clipboard says `copy`, and a native drag offers copy and
   * link but not move. What the receiver can do is write to it, which RL-20
   * permits and the watcher notices (ADR-0047). Turning staging off is
   * agreeing to that.
   */
  async handOut(ids: readonly AssetId[], byName: boolean, kind: HandoffKind): Promise<string[]> {
    if (byName) return this.stage(ids, kind);
    const files: string[] = [];
    for (const id of ids) {
      const path = await this.locate(id);
      if (path !== undefined) files.push(path);
    }
    return files;
  }

  /**
   * Files with readable names, for handing this selection to another
   * application (ADR-0034).
   *
   * Staged inside the library under the name the library shows, because the
   * name on disk is an id and nobody can read that. Version 1 had a second
   * case — a `referenced` original handed over where it lay — and version 2
   * has one storage mode (RL-19), so this one path serves every asset.
   *
   * Assets whose bytes are not on this machine are skipped rather than passed
   * on as a path that resolves to nothing: a handoff with a hole in it is worse
   * than a shorter one, which is the rule `copyPaths` already follows.
   *
   * Each gesture's copies go in a directory of their own, and once they are in
   * place the previous gesture of the same kind loses its: only the latest set
   * of each can still be asked for (ADR-0034, amended 2026-11-23).
   */
  async stage(ids: readonly AssetId[], kind: HandoffKind): Promise<string[]> {
    const open = this.#open;
    if (open === undefined) return [];

    const handoff = handoffName(kind);
    const files: string[] = [];
    for (const id of ids) {
      const record = open.index.findFile(id);
      const name = open.index.displayName(id);
      if (record === undefined || name === undefined) continue;

      const source = await this.locate(id);
      if (source === undefined) continue;
      try {
        const { path } = await stageFile(open.root, source, fileNameFor(name, record.ext), handoff);
        files.push(path);
      } catch (error) {
        log.warn("an asset could not be staged", {
          reason: error instanceof Error ? error.message : "unknown",
        });
      }
    }
    // Nothing staged means nothing replaced the last set, which may still be
    // on the clipboard.
    if (files.length > 0) {
      await pruneHandoffs(open.root, kind, handoff).catch((error: unknown) => {
        log.warn("earlier handoffs could not be pruned", {
          reason: error instanceof Error ? error.message : "unknown",
        });
      });
    }
    return files;
  }

  /**
   * One asset as a PNG, for putting on the clipboard as a picture, or
   * `undefined` when there is no picture to be had.
   *
   * The decoder is imported here rather than at the top, for the reason
   * `#serveRender` gives: a window that never copies an image never loads
   * sharp. The work runs on libvips' own threads, so the one thing this costs
   * main's thread is the wait.
   */
  async still(id: AssetId): Promise<Buffer | undefined> {
    const open = this.#open;
    if (open === undefined) return undefined;
    const record = open.index.findFile(id);
    if (record === undefined) return undefined;
    const path = await this.locate(id);
    if (path === undefined) return undefined;

    try {
      const { renderStill } = await import("@roost/media");
      return await renderStill(path, formatFromExtension(record.ext));
    } catch (error) {
      // A video, a BMP, a RAW with no preview, a file that is not what its name
      // says. The caller says so; nothing on the clipboard has been touched.
      log.debug("could not make a picture to copy", {
        asset: id,
        reason: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  async handle(request: Request): Promise<Response> {
    return allowCrossOrigin(await this.#route(request));
  }

  async #route(request: Request): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
    }

    const route = parseRoostUrl(request.url);
    if (!route.ok) {
      // The reason names nothing the renderer supplied that it does not already
      // know, but it is worth having in the log: a malformed roost:// URL is a
      // renderer bug, and the URL is where it is visible.
      log.warn("rejected a roost:// URL", { reason: route.reason });
      return new Response(null, { status: 400 });
    }

    const open = this.#open;
    if (open === undefined) return new Response(null, { status: 404 });

    if (route.value.kind === "thumb") return this.#serveThumb(open, route.value);
    if (route.value.kind === "page") return this.#servePage(open, route.value);
    if (route.value.kind === "subtitle") return this.#serveSubtitle(open, route.value);
    if (route.value.kind === "render") return this.#serveRender(open, route.value);
    return this.#serveFile(open, route.value, request);
  }

  /**
   * One page of a document, rendered on demand.
   *
   * Neither a stored thumbnail nor the file itself, which is why it is a third
   * route rather than a use of the other two: page-through needs a picture per
   * page and a library that stored one per page would be storing a rendering
   * nobody asked for.
   *
   * Rendered **here**, in the process that draws the window, which is a
   * deliberate exception of the same kind ADR-0008 already takes for the
   * read-only database handle: bytes cannot cross IPC, so the process that
   * serves them is the process that must make them. It is affordable because
   * the backend is WASM rather than a native decoder — nothing is `dlopen`ed
   * and nothing is loaded until the first page is asked for — and because a
   * page costs single-digit milliseconds (ADR-0016).
   */
  async #servePage(open: OpenLibrary, route: Extract<Route, { kind: "page" }>): Promise<Response> {
    const path = await this.locate(route.id);
    if (path === undefined) return new Response(null, { status: 404 });

    try {
      // Imported here rather than at the top of the file: a window that never
      // opens a document never loads a PDF backend, and cold start is an M3
      // acceptance criterion that M4 must not spend.
      const { renderPage } = await import("@roost/media/document");
      const page = await renderPage(path, route.index, route.width);
      const { encodePng } = await import("@roost/media/png");
      const png = encodePng(page.pixels, page.width, page.height);

      return new Response(new Uint8Array(png), {
        headers: {
          "content-type": "image/png",
          "content-length": String(png.byteLength),
          // Content-addressed like a thumbnail: the hash, the page, and the
          // width fix the pixels, so nothing behind this URL can change.
          "cache-control": "public, max-age=31536000, immutable",
        },
      });
    } catch (error) {
      // An encrypted PDF, a page past the end, a file that is not a document at
      // all. A missing picture, not a broken window.
      log.debug("could not render a page", {
        asset: route.id,
        page: route.index,
        reason: error instanceof Error ? error.message : String(error),
      });
      return new Response(null, { status: 404, headers: { "cache-control": "max-age=5" } });
    }
  }

  /**
   * A picture for an asset a browser cannot draw (ADR-0040 §7).
   *
   * HEIC, RAW and TIFF all import, all get thumbnails, and all used to open as
   * an empty pane: the pane loads the asset's own bytes into an `<img>`, and
   * Chromium decodes none of the three. This renders one on demand — the same
   * exception `#servePage` takes, for the same reason, and with the same escape
   * hatch: the decoder is imported **here**, so a window that never opens one of
   * these three never loads sharp at all.
   *
   * Not cached as `immutable` like a thumbnail. It is content-addressed and its
   * bytes are stable, but a rendition is expensive to keep and cheap to make
   * again — a HEIC is ~200 ms — so it is left to the ordinary cache.
   */
  async #serveRender(
    open: OpenLibrary,
    route: Extract<Route, { kind: "render" }>,
  ): Promise<Response> {
    const record = open.index.findFile(route.id);
    if (record === undefined) return new Response(null, { status: 404 });

    const path = await this.locate(route.id);
    if (path === undefined) return new Response(null, { status: 404 });

    try {
      const { renderForBrowser } = await import("@roost/media");
      const rendition = await renderForBrowser(path, formatFromExtension(record.ext));

      return new Response(new Uint8Array(rendition.bytes), {
        headers: {
          "content-type": rendition.mediaType,
          "content-length": String(rendition.bytes.byteLength),
          "cache-control": "public, max-age=3600",
        },
      });
    } catch (error) {
      // A RAW with no embedded preview, a HEIC on a machine with no libheif, a
      // file that is not what its name says. A missing picture, not a broken
      // window — and the pane falls back to the thumbnail it already has.
      log.debug("could not render a preview", {
        asset: route.id,
        reason: error instanceof Error ? error.message : String(error),
      });
      return new Response(null, { status: 404, headers: { "cache-control": "max-age=5" } });
    }
  }

  #serveThumb(open: OpenLibrary, route: Extract<Route, { kind: "thumb" }>): Response {
    const bytes = open.index.thumbnail(route.id, route.size);
    if (bytes === undefined) return missingThumbnail();
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": "image/webp",
        "content-length": String(bytes.byteLength),
        // Still a year and still `immutable`, and still free correctness —
        // but for a different reason than version 1's. The bytes behind an id
        // *can* change now (RL-20), so what makes this safe is that the
        // renderer puts the derive time in the query string: a re-derived
        // thumbnail is a new address rather than new bytes at an old one
        // (ADR-0047, `thumbnail.ts`).
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  }

  /**
   * A caption track, as WebVTT (ADR-0025).
   *
   * Read whole and converted rather than streamed: `<track>` has no use for a
   * range, a subtitle is kilobytes, and the conversion needs the text anyway.
   * The ceiling is what keeps that honest — a file claiming to be a subtitle
   * and holding a gigabyte is refused rather than read onto main's thread.
   *
   * **No range support and no `accept-ranges`.** Saying a resource is
   * range-able and then ignoring the header is worse than saying nothing.
   */
  async #serveSubtitle(
    open: OpenLibrary,
    route: Extract<Route, { kind: "subtitle" }>,
  ): Promise<Response> {
    const record = open.index.findFile(route.id);
    if (record === undefined) return new Response(null, { status: 404 });
    if (!isConvertible(record.ext)) {
      // ASS and an embedded stream both need ffmpeg, which is a capability and
      // may be absent. Until that arrives this is honest about not being able
      // to answer, rather than serving something a `<track>` cannot read.
      return new Response(null, { status: 415 });
    }

    const path = open.storage.locate(route.id, record.ext);

    try {
      const info = await stat(path);
      if (!info.isFile() || info.size > MAX_SUBTITLE_BYTES) {
        return new Response(null, { status: info.isFile() ? 413 : 404 });
      }
      const text = await readFile(path, "utf8");
      return new Response(toWebVtt(text), {
        headers: {
          "content-type": "text/vtt; charset=utf-8",
          "cache-control": "public, max-age=31536000, immutable",
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  }

  async #serveFile(
    open: OpenLibrary,
    route: Extract<Route, { kind: "file" }>,
    request: Request,
  ): Promise<Response> {
    const found = await resolve(open, route.id);
    // An asset whose file is gone (RL-25). `roost doctor` reports it; the grid
    // shows a cell without a preview.
    if (found === undefined) return new Response(null, { status: 404 });
    const { path, ext, size } = found;

    const type = mediaTypeOf(formatFromExtension(ext));
    const requested = parseRange(request.headers.get("range"), size);
    if (requested.kind === "unsatisfiable") {
      return new Response(null, {
        status: 416,
        headers: { "content-range": `bytes */${size}`, "accept-ranges": "bytes" },
      });
    }

    const slice: Slice =
      requested.kind === "whole" ? { start: 0, end: Math.max(0, size - 1) } : requested.slice;
    const length = size === 0 ? 0 : slice.end - slice.start + 1;

    const headers: Record<string, string> = {
      "content-type": type,
      "content-length": String(length),
      "accept-ranges": "bytes",
      "cache-control": "public, max-age=31536000, immutable",
    };
    if (requested.kind === "partial") headers["content-range"] = contentRange(slice, size);

    // HEAD gets the headers and no body; a body on a HEAD response is a
    // protocol error, not merely wasteful.
    if (request.method === "HEAD" || length === 0) {
      return new Response(null, { status: requested.kind === "partial" ? 206 : 200, headers });
    }

    // Streamed rather than read: ADR-0008's whole point is that a 4 GB video
    // costs a chunk per request instead of its size.
    const stream = createReadStream(path, { start: slice.start, end: slice.end });
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      status: requested.kind === "partial" ? 206 : 200,
      headers,
    });
  }
}

/**
 * The one header a caption track cannot do without (ADR-0025).
 *
 * **A `<track>` is fetched with CORS or not at all.** Every other consumer here
 * is a no-cors load — an `<img>` draws a cross-origin picture and a `<video>`
 * plays a cross-origin file without asking anyone — but a text track's cues are
 * *read* by the page, so the HTML specification requires the media element to
 * carry `crossorigin` and the response to allow the origin. Without it the
 * track ends at `readyState 3` with no cues, no console message and no event:
 * the subtitle simply never appears, which is how this was reported on
 * 2026-09-08.
 *
 * Same-origin was never available. The window is `file://` in a packaged build
 * and `http://localhost` under `pnpm dev`, and `roost:` is a `standard` scheme
 * whose origin is the *host* — so `roost://subtitle/…` is cross-origin to the
 * document, and to `roost://file/…` as well.
 *
 * `*` rather than an origin, and on every response: the alternative is a header
 * that varies with how the window was loaded, which is the kind of difference
 * that works in `pnpm dev` and fails once packaged. It grants nothing new —
 * `supportFetchAPI` stays off, so no script can read these bytes as data, and
 * the CSP still lists `roost:` in `img-src` and `media-src` only.
 */
function allowCrossOrigin(response: Response): Response {
  response.headers.set("access-control-allow-origin", "*");
  return response;
}

interface OpenLibrary {
  readonly root: string;
  readonly index: ReadOnlyIndex;
  readonly storage: FileStore;
}

/**
 * A thumbnail that has not been generated yet.
 *
 * Not a bare 404: the grid learns a thumbnail is absent by asking for it, which
 * is right — it avoids a `has_thumbnail` column duplicating what the store
 * already answers — but `roost-old` measured the grid re-asking on every scroll
 * back over a folder of videos. Ten seconds absorbs a scroll without outliving
 * an import that is generating thumbnails while someone watches.
 */
function missingThumbnail(): Response {
  return new Response(null, { status: 404, headers: { "cache-control": "public, max-age=10" } });
}

/**
 * Where an asset's bytes are, and how large they are right now.
 *
 * Main's own copy of what `@roost/library`'s `resolveFile` does, because this
 * process holds a read-only index and a store rather than a `Library`, and
 * ADR-0006 keeps the engine's API out of the process that draws the window.
 *
 * The fallback is RL-9b's: an application that saved a `.docx` as a `.pdf`
 * leaves the file under a name the journalled extension no longer describes,
 * and `ops/REGISTRY.md` requires a reader that cannot find `<id>.<ext>` to look
 * for `<id>.*`. **Two files is RL-12** — reported by `doctor`, and served as
 * nothing here rather than guessed at.
 *
 * The size is read from the file and never from the index: the bytes may have
 * changed since anything last looked (RL-20), and answering a range against a
 * stale size hands a player the wrong bytes.
 */
async function resolve(
  open: OpenLibrary,
  id: AssetId,
): Promise<{ path: string; ext: string; size: number } | undefined> {
  const record = open.index.findFile(id);
  if (record === undefined) return undefined;

  const expected = open.storage.locate(id, record.ext);
  const known = await sizeOf(expected);
  if (known !== undefined) return { path: expected, ext: record.ext, size: known };

  const found = await open.storage.findFiles(id);
  if (found.length !== 1) return undefined;
  const only = found[0] as StoredFile;
  const size = await sizeOf(only.path);
  return size === undefined ? undefined : { path: only.path, ext: only.ext, size };
}

async function sizeOf(path: string): Promise<number | undefined> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : undefined;
  } catch {
    return undefined;
  }
}
