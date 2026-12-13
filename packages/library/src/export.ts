import { constants } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { extname, join } from "node:path";
import { type AssetId, type FolderRow, fileNameFor, logger } from "@roost/core";
import { UnknownFolderError } from "./error.js";
import { childrenById } from "./folder-tree.js";
import type { Library } from "./library.js";

/**
 * How many suffixed names to try before giving up on one asset.
 *
 * A destination already holding `photo (1..64).jpg` is a person exporting the
 * same selection over and over, not a collision to keep resolving. Failing is
 * more useful than writing a sixty-fifth copy nobody asked for.
 */
// roost-props (temporary): exported for properties-export.ts (ADR-0081).
export const MAX_COLLISIONS = 64;

const log = logger("export");

export interface ExportReport {
  readonly exported: number;
  readonly renamed: number;
  readonly missing: number;
  readonly failed: number;
}

/**
 * Copies assets' originals into a directory outside the library.
 *
 * The only place this project writes into a user's own directory, and it does
 * so under two conditions that make it the opposite of the pattern
 * the user chose the directory, and nothing inside the library is read for
 * anything but its bytes. No file under `files/` is moved, modified or removed.
 *
 * Assets are exported under the name the library shows for them, joined to the
 * extension on disk — the store's naming is an implementation detail
 * (invariant 3), and a folder of ids is not an export anyone wanted. Where
 * two assets carry the same name, the second gets a numbered suffix and the
 * report says how many that happened to.
 */
export async function exportAssets(
  library: Library,
  assets: readonly AssetId[],
  destination: string,
): Promise<ExportReport> {
  await mkdir(destination, { recursive: true });
  const tally = { exported: 0, renamed: 0, missing: 0, failed: 0 };
  await copyAssets(library, assets, destination, tally, () => {});
  return tally;
}

/** What exporting a folder did: {@link ExportReport}, and where it went. */
export interface FolderExportReport extends ExportReport {
  /**
   * The directory made for the folder, inside the one chosen: the folder's
   * name, or that name numbered when the destination already held it.
   */
  readonly directory: string;
  /** Directories made, the folder's own included. */
  readonly folders: number;
}

/** How far a folder's export has got, in copies: an asset in two folders is two. */
export interface FolderExportProgress {
  readonly done: number;
  readonly total: number;
}

/**
 * Copies a folder out of the library as a directory, its subfolders as
 * directories inside it (ADR-0080).
 *
 * The reverse of an imported directory (ADR-0058), with {@link exportAssets}'
 * naming. Three rules make it a picture of the folder rather than of a query:
 * an asset in two folders of the subtree is copied into **both** directories,
 * because it is in both; the subfolders always come, whatever *Show subfolder
 * contents* says; and the trash stays behind. An empty folder still becomes
 * a directory.
 *
 * The folder's directory is **always new**: a destination already holding one
 * of that name gets `Name (2)` beside it, so an export never mixes into
 * something that was there, and running it twice gives two directories rather
 * than a hundred numbered files. Its subdirectories are inside that new one,
 * so they cannot meet anything either, except a sibling of the same name the
 * journal allowed (ADR-0061's rule is refused before the journal, not by
 * replay), whose files then share one directory and are numbered as a
 * collision.
 */
export async function exportFolder(
  library: Library,
  folder: number,
  destination: string,
  onProgress: (progress: FolderExportProgress) => void = () => {},
): Promise<FolderExportReport> {
  const rows = library.db.repo.folders();
  const root = rows.find((row) => row.id === folder);
  if (root === undefined) throw new UnknownFolderError(folder);

  const plan = planFolder(library, rows, root);
  const total = plan.reduce((sum, entry) => sum + entry.assets.length, 0);

  await mkdir(destination, { recursive: true });
  const directory = await freshDirectory(destination, directoryName(root.name));
  const top = join(destination, directory);

  const tally = { exported: 0, renamed: 0, missing: 0, failed: 0 };
  let done = 0;
  onProgress({ done, total });
  for (const entry of plan) {
    const into = join(top, ...entry.path);
    await mkdir(into, { recursive: true });
    await copyAssets(library, entry.assets, into, tally, () => {
      done += 1;
      onProgress({ done, total });
    });
  }

  return { ...tally, directory, folders: plan.length };
}

// roost-props (temporary): exported for properties-export.ts (ADR-0081).
export interface PlannedFolder {
  /** Directory names below the folder's own; empty for the folder itself. */
  readonly path: readonly string[];
  readonly assets: readonly AssetId[];
}

/**
 * Every folder of the subtree, parents first, with the live assets directly in
 * each. Read whole before the first copy, so the count is known and a folder
 * edited meanwhile cannot move the walk.
 */
// roost-props (temporary): exported for properties-export.ts (ADR-0081).
export function planFolder(
  library: Library,
  rows: readonly FolderRow[],
  root: FolderRow,
): PlannedFolder[] {
  const children = childrenById(rows);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const plan: PlannedFolder[] = [];
  const seen = new Set<number>();
  const frontier: { id: number; path: string[] }[] = [{ id: root.id, path: [] }];

  while (frontier.length > 0) {
    const next = frontier.shift();
    // A parent cycle the journal could hold costs a folder, not a hang
    // (`descendants` makes the same choice).
    if (next === undefined || seen.has(next.id)) continue;
    seen.add(next.id);
    plan.push({ path: next.path, assets: library.db.repo.assetsInFolders([next.id]) });
    for (const child of children.get(next.id) ?? []) {
      const row = byId.get(child);
      if (row !== undefined)
        frontier.push({ id: child, path: [...next.path, directoryName(row.name)] });
    }
  }
  return plan;
}

/**
 * A folder name as a directory name.
 *
 * The window refuses a `/` in a folder's name, but replay accepts whatever the
 * journal says, and `.` or `..` as a directory would climb out of the export.
 */
// roost-props (temporary): exported for properties-export.ts (ADR-0081).
export function directoryName(name: string): string {
  const clean = name.replaceAll("/", "_").replaceAll("\0", "_").trim();
  if (clean === "" || clean === "." || clean === "..") return `_${clean}`;
  return clean;
}

/** Makes `name` in `destination`, or the first `name (n)` free, and returns which. */
// roost-props (temporary): exported for properties-export.ts (ADR-0081).
export async function freshDirectory(destination: string, name: string): Promise<string> {
  for (let attempt = 1; attempt <= MAX_COLLISIONS; attempt += 1) {
    const candidate = attempt === 1 ? name : `${name} (${attempt})`;
    try {
      // Not recursive: a directory already there must be an error, or two
      // exports of one folder would land in one directory.
      await mkdir(join(destination, candidate));
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error(`${name}: the destination already holds ${MAX_COLLISIONS} of them`);
}

interface Tally {
  exported: number;
  renamed: number;
  missing: number;
  failed: number;
}

async function copyAssets(
  library: Library,
  assets: readonly AssetId[],
  destination: string,
  tally: Tally,
  onCopied: () => void,
): Promise<void> {
  for (const id of assets) {
    const summary = library.db.repo.findAsset(id);
    if (summary === undefined) {
      tally.missing += 1;
      onCopied();
      continue;
    }

    const source = library.storage.locate(id, summary.ext);

    try {
      const outcome = await copyOut(source, destination, fileNameFor(summary.name, summary.ext));
      tally.exported += 1;
      if (outcome === "renamed") tally.renamed += 1;
    } catch (error) {
      // A missing source is the expected failure — an asset whose file is gone
      // (RL-25) — and it is not the same thing as a full disk, so the two are
      // counted apart even though neither stops the run.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") tally.missing += 1;
      else {
        tally.failed += 1;
        log.warn("an asset could not be exported", {
          reason: error instanceof Error ? error.message : "unknown",
        });
      }
    }
    onCopied();
  }
}

/**
 * Copies to the first free name, and says whether that was the one asked for.
 *
 * `COPYFILE_EXCL` rather than "check then write": between the check and the
 * write is where a second export of the same selection overwrites the first.
 */
async function copyOut(
  source: string,
  destination: string,
  name: string,
): Promise<"exported" | "renamed"> {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);

  for (let attempt = 1; attempt <= MAX_COLLISIONS; attempt += 1) {
    const candidate = attempt === 1 ? name : `${stem} (${attempt})${ext}`;
    try {
      await copyFile(source, join(destination, candidate), constants.COPYFILE_EXCL);
      return attempt === 1 ? "exported" : "renamed";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }

  throw new Error(`${name}: the destination already holds ${MAX_COLLISIONS} copies`);
}
