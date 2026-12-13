// roost-props (temporary): this whole file is Export file properties… (ADR-0081),
// made for Catalogger's Import File Properties and to be removed in one commit
// with the other lines marked `roost-props (temporary)`. Not parity for the
// Rust build.
import { constants } from "node:fs";
import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { type AssetId, fileNameFor, logger } from "@roost/core";
import { UnknownFolderError } from "./error.js";
import { directoryName, freshDirectory, MAX_COLLISIONS, planFolder } from "./export.js";
import type { Library } from "./library.js";

/** The name of the file the export writes, at the top of its directory. */
export const PROPERTIES_FILE = "roost-properties.json";

/** One moment of an asset's timeline, as the export writes it. */
export interface PropertiesTimelineEntry {
  /** Milliseconds into the medium; `null` for a comment about the whole file. */
  readonly at_ms: number | null;
  readonly text: string;
}

/** One file of the exported folder, as `roost-properties.json` lists it. */
export interface PropertiesFile {
  /**
   * Relative to the folder's own directory, `/`-separated: the name Export
   * folder… gives the same asset in a fresh directory.
   */
  readonly path: string;
  readonly size: number;
  /** BLAKE3 over the whole file, lowercase hex, when Roost has derived one. */
  readonly content_hash: string | null;
  /** Tag names, sorted. */
  readonly tags: readonly string[];
  readonly source: string | null;
  readonly note: string | null;
  /** By moment; comments without one last, in the order they were written. */
  readonly timeline: readonly PropertiesTimelineEntry[];
  /** The subtitle files written for this file, relative to the export's directory. */
  readonly subtitles: readonly string[];
}

/** The whole of `roost-properties.json`, version 1. */
export interface PropertiesDocument {
  readonly format: "roost-file-properties";
  readonly version: 1;
  /** When it was written: ISO 8601 with the local offset. */
  readonly exported: string;
  /** The folder's name. */
  readonly folder: string;
  readonly files: readonly PropertiesFile[];
}

/** What exporting a folder's properties did. */
export interface PropertiesExportReport {
  /** The directory made inside the one chosen, `<Folder> properties` or numbered. */
  readonly directory: string;
  /** Files listed in `roost-properties.json`; an asset in two subfolders is two. */
  readonly files: number;
  /** Subtitle files written. */
  readonly subtitles: number;
  /**
   * Files and subtitle tracks whose file the library does not have. A file
   * with a size in the index is still listed, under that size.
   */
  readonly missing: number;
  /** Anything else that could not be read or written. */
  readonly failed: number;
}

/** How far it has got, in listed files, as Export folder… counts copies. */
export interface PropertiesExportProgress {
  readonly done: number;
  readonly total: number;
}

const log = logger("properties-export");

/**
 * Writes the tags, source, note, timeline and subtitle tracks of every live
 * file in a folder's subtree into a new directory, for Catalogger to import
 * (ADR-0081, temporary).
 *
 * The paths are the names {@link exportFolder} gives the same folder in a fresh
 * directory: the same walk, the same names and the same ` (n)` numbering, done
 * in memory per directory instead of by `COPYFILE_EXCL` on disk. A file the
 * library has lost takes no name there, so it takes none here either.
 *
 * Nothing is journalled and nothing in the library changes: the files are only
 * read, and only the directory made here is written into.
 */
export async function exportFolderProperties(
  library: Library,
  folder: number,
  destination: string,
  onProgress: (progress: PropertiesExportProgress) => void = () => {},
  now: Date = new Date(),
): Promise<PropertiesExportReport> {
  const rows = library.db.repo.folders();
  const root = rows.find((row) => row.id === folder);
  if (root === undefined) throw new UnknownFolderError(folder);

  const plan = planFolder(library, rows, root);
  const total = plan.reduce((sum, entry) => sum + entry.assets.length, 0);

  await mkdir(destination, { recursive: true });
  const directory = await freshDirectory(destination, `${directoryName(root.name)} properties`);
  const top = join(destination, directory);

  const files: PropertiesFile[] = [];
  // Lowercased relative paths already written into the export's directory, so
  // that two subtitles never meet there, even on a disk that folds case.
  const written = new Set<string>([PROPERTIES_FILE.toLowerCase()]);
  let subtitles = 0;
  let missing = 0;
  let failed = 0;
  let done = 0;
  onProgress({ done, total });

  for (const entry of plan) {
    // The names Export folder… took in this directory, as `copyOut` meets them.
    const taken = new Set<string>();
    for (const id of entry.assets) {
      done += 1;
      const detail = library.db.repo.assetDetail(id);
      if (detail === undefined) {
        missing += 1;
        onProgress({ done, total });
        continue;
      }

      const size = await sizeOnDisk(library.storage.locate(id, detail.ext));
      const present = typeof size === "number";
      if (size === "failed") failed += 1;
      if (size === undefined) missing += 1;
      const name = exportedName(fileNameFor(detail.name, detail.ext), taken, present);
      // Past the collision limit Export folder…'s copy failed as well.
      if (name === undefined && present) failed += 1;
      const listedSize = present ? size : detail.size;
      if (name === undefined || listedSize === null) {
        onProgress({ done, total });
        continue;
      }

      const tracks: string[] = [];
      const wanted = subtitleNames(library, id, stemOf(name, detail.ext));
      for (const track of wanted) {
        const relative = freeSubtitlePath(entry.path, track.name, written);
        try {
          await mkdir(join(top, ...entry.path), { recursive: true });
          await copyFile(
            library.storage.locate(track.id, track.ext),
            join(top, relative),
            constants.COPYFILE_EXCL,
          );
          written.add(relative.toLowerCase());
          tracks.push(relative);
          subtitles += 1;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") missing += 1;
          else {
            failed += 1;
            log.warn("a subtitle could not be exported", {
              reason: error instanceof Error ? error.message : "unknown",
            });
          }
        }
      }

      const comments = library.db.repo.commentsFor(id);
      files.push({
        path: [...entry.path, name].join("/"),
        size: listedSize,
        content_hash: detail.contentHash ?? null,
        tags: [...detail.tags].sort(),
        source: nonEmpty(detail.sourceUrl),
        note: nonEmpty(detail.note),
        // `commentsFor` already orders them so: by moment, untimed last, by id.
        timeline: comments.map((comment) => ({ at_ms: comment.atMs, text: comment.body })),
        subtitles: tracks,
      });
      onProgress({ done, total });
    }
  }

  const document: PropertiesDocument = {
    format: "roost-file-properties",
    version: 1,
    exported: isoWithOffset(now),
    folder: root.name,
    files,
  };
  await writeFile(join(top, PROPERTIES_FILE), `${JSON.stringify(document, null, 2)}\n`, {
    flag: "wx",
  });

  return { directory, files: files.length, subtitles, missing, failed };
}

/** The file's size, `undefined` when it is gone, `"failed"` when it cannot be read. */
async function sizeOnDisk(path: string): Promise<number | undefined | "failed"> {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    log.warn("a file could not be measured", {
      reason: error instanceof Error ? error.message : "unknown",
    });
    return "failed";
  }
}

/**
 * The name `copyOut` in `export.ts` gives `name` in a directory already
 * holding `taken`, reserving it when the file is there to be copied. A file
 * that is not takes nothing, as its failed copy took nothing, and is given the
 * name it would have had. `undefined` past {@link MAX_COLLISIONS}, where the
 * copy fails too.
 */
function exportedName(name: string, taken: Set<string>, reserve: boolean): string | undefined {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let attempt = 1; attempt <= MAX_COLLISIONS; attempt += 1) {
    const candidate = attempt === 1 ? name : `${stem} (${attempt})${ext}`;
    if (taken.has(candidate)) continue;
    if (reserve) taken.add(candidate);
    return candidate;
  }
  return undefined;
}

/** A file's exported name without its own extension: `film (2).mp4` → `film (2)`. */
function stemOf(name: string, ext: string): string {
  if (ext === "") return name;
  const suffix = `.${ext}`;
  return name.toLowerCase().endsWith(suffix) ? name.slice(0, name.length - suffix.length) : name;
}

interface WantedSubtitle {
  readonly id: AssetId;
  readonly ext: string;
  readonly name: string;
}

/**
 * The live tracks attached to an asset, in their order, named after the video:
 * `film.srt` for one; for several `film.<lang>.srt`, or without a language
 * `film.srt` for the first and `film.2.srt`, `film.3.srt` for the next.
 */
function subtitleNames(library: Library, asset: AssetId, stem: string): WantedSubtitle[] {
  const tracks = library.db.repo
    .subtitlesFor(asset)
    .filter((track) => library.db.repo.trashedAt(track.trackId) === null);
  let unnamed = 0;
  return tracks.map((track) => {
    const ext = track.ext === "" ? "" : `.${track.ext}`;
    let name: string;
    if (tracks.length === 1) name = `${stem}${ext}`;
    else if (track.lang !== null && track.lang.trim() !== "")
      name = `${stem}.${track.lang.trim()}${ext}`;
    else {
      unnamed += 1;
      name = unnamed === 1 ? `${stem}${ext}` : `${stem}.${unnamed}${ext}`;
    }
    return { id: track.trackId, ext: track.ext, name: directoryName(name) };
  });
}

/**
 * `name` in the directory `path` of the export, or the first `stem.<n>.ext`
 * not written there yet.
 */
function freeSubtitlePath(path: readonly string[], name: string, written: Set<string>): string {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let attempt = 1; ; attempt += 1) {
    const candidate = [...path, attempt === 1 ? name : `${stem}.${attempt}${ext}`].join("/");
    if (!written.has(candidate.toLowerCase())) return candidate;
  }
}

function nonEmpty(text: string | null): string | null {
  return text === null || text.trim() === "" ? null : text;
}

/** `2026-12-13T10:00:00+07:00`: local time, to the second, with its offset. */
export function isoWithOffset(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const hours = pad(Math.floor(Math.abs(offset) / 60));
  const minutes = pad(Math.abs(offset) % 60);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${hours}:${minutes}`
  );
}
