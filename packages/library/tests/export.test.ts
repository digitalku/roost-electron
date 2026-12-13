import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssetId } from "@roost/core";
import {
  addToFolder,
  createFolder,
  exportAssets,
  exportFolder,
  type FolderExportProgress,
  importInto,
  Library,
  renameAsset,
  trashAssets,
} from "@roost/library";
import { gradient } from "@roost/media";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("exporting originals out of a library", () => {
  let dir: string;
  let out: string;
  let library: Library;
  let ids: AssetId[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "roost-export-"));
    out = join(dir, "out");
    const source = join(dir, "pictures");
    await mkdir(source, { recursive: true });
    for (const [index, name] of ["alpha.png", "beta.png", "gamma.jpg"].entries()) {
      await writeFile(
        join(source, name),
        await gradient(60, 40, index + 1, name.endsWith(".jpg") ? "jpeg" : "png"),
      );
    }

    library = await Library.create(join(dir, "library"), "test");
    await importInto(library, [source]);
    ids = library.db.repo.allIds();
  });

  /**
   * The id of the asset the library shows under `name`. `allIds` is not ordered.
   *
   * The name carries no extension (RL-33), so `alpha` finds `alpha.png`: the
   * filename an export writes is the name joined to the extension on disk.
   */
  const idOf = (name: string): AssetId =>
    ids.find((id) => library.db.repo.findAsset(id)?.name === name) as AssetId;

  afterEach(async () => {
    await library.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("writes the library's names, not the store's", async () => {
    // The store's filename is the asset's id (RL-9). A folder of ids is not
    // an export anybody wanted.
    const report = await exportAssets(library, ids, out);

    expect(report).toEqual({ exported: 3, renamed: 0, missing: 0, failed: 0 });
    expect((await readdir(out)).sort()).toEqual(["alpha.png", "beta.png", "gamma.jpg"]);
  });

  it("copies the bytes, and leaves the originals where they were", async () => {
    const alpha = idOf("alpha");
    await exportAssets(library, [alpha], out);

    const written = (await readdir(out))[0] as string;
    const record = library.db.repo.findFile(alpha);
    const stored = library.storage.locate(alpha, record?.ext ?? "");

    expect(await readFile(join(out, written))).toEqual(await readFile(stored));
    // Invariant 6 is about the other direction, and an export must not become
    // a move: the store still holds what it held.
    expect(await readFile(stored)).toBeDefined();
  });

  it("suffixes a name the destination already holds, and says how often", async () => {
    await exportAssets(library, ids, out);
    const again = await exportAssets(library, ids, out);

    expect(again.exported).toBe(3);
    expect(again.renamed).toBe(3);
    expect((await readdir(out)).sort()).toEqual([
      "alpha (2).png",
      "alpha.png",
      "beta (2).png",
      "beta.png",
      "gamma (2).jpg",
      "gamma.jpg",
    ]);
  });

  it("refuses to let a name escape the directory the user chose", async () => {
    // The name is user-authored — `roost rename` will take anything the
    // library's own rules allow — so it is not trusted as a path.
    const alpha = idOf("alpha");
    await renameAsset(library, alpha, "../escaped");
    await exportAssets(library, [alpha], out);

    expect(await readdir(out)).toEqual(["escaped.png"]);
    expect(await readdir(dir)).not.toContain("escaped.png");
  });

  it("keeps the extension when a rename dropped or contradicted it", async () => {
    // A file the desktop cannot open is not an export, and the library allows a
    // name with no extension at all — or with the wrong one, which is why the
    // real extension is appended rather than substituted: `photo.png.jpg` says
    // what happened, and silently rewriting the name the user chose does not.
    const alpha = idOf("alpha");
    await renameAsset(library, alpha, "no extension here");
    await exportAssets(library, [alpha], out);

    expect(await readdir(out)).toEqual(["no extension here.png"]);

    const beta = idOf("beta");
    await renameAsset(library, beta, "lying.jpg");
    await exportAssets(library, [beta], out);
    expect(await readdir(out)).toContain("lying.jpg.png");
  });

  it("counts an asset it cannot find rather than failing the run", async () => {
    const missing = "ZZZZZZZZZZZZ" as AssetId;
    const report = await exportAssets(library, [missing, ...ids], out);

    expect(report).toEqual({ exported: 3, renamed: 0, missing: 1, failed: 0 });
    expect(await readdir(out)).toHaveLength(3);
  });

  it("creates the destination when it is not there yet", async () => {
    const nested = join(out, "one", "two");
    const report = await exportAssets(library, [idOf("alpha")], nested);

    expect(report.exported).toBe(1);
    expect(await readdir(nested)).toHaveLength(1);
  });
});

describe("exporting a folder as a directory (ADR-0080)", () => {
  let dir: string;
  let out: string;
  let library: Library;
  let ids: AssetId[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "roost-export-folder-"));
    out = join(dir, "out");
    const source = join(dir, "pictures");
    await mkdir(source, { recursive: true });
    for (const [index, name] of ["alpha.png", "beta.png", "gamma.png", "delta.png"].entries()) {
      await writeFile(join(source, name), await gradient(40, 30, index + 1, "png"));
    }
    library = await Library.create(join(dir, "library"), "test");
    await importInto(library, [source]);
    ids = library.db.repo.allIds();
  });

  afterEach(async () => {
    await library.close();
    await rm(dir, { recursive: true, force: true });
  });

  const idOf = (name: string): AssetId =>
    ids.find((id) => library.db.repo.findAsset(id)?.name === name) as AssetId;

  /** Every file under `root`, as paths relative to it, sorted. */
  const tree = async (root: string): Promise<string[]> =>
    (await readdir(root, { recursive: true, withFileTypes: true }))
      .map(
        (entry) =>
          join(entry.parentPath.slice(root.length + 1), entry.name) +
          (entry.isDirectory() ? "/" : ""),
      )
      .sort();

  it("makes the folder a directory and its subfolders directories inside it", async () => {
    const bali = await createFolder(library, "Bali", null);
    const beach = await createFolder(library, "Beach", bali);
    const night = await createFolder(library, "Night", beach);
    await createFolder(library, "Empty", bali);
    await addToFolder(library, [idOf("alpha")], bali);
    await addToFolder(library, [idOf("beta")], beach);
    await addToFolder(library, [idOf("gamma")], night);
    await addToFolder(library, [idOf("delta")], await createFolder(library, "Elsewhere", null));

    const report = await exportFolder(library, bali, out);

    expect(report).toEqual({
      exported: 3,
      renamed: 0,
      missing: 0,
      failed: 0,
      directory: "Bali",
      folders: 4,
    });
    expect(await tree(out)).toEqual([
      "Bali/",
      "Bali/Beach/",
      "Bali/Beach/Night/",
      "Bali/Beach/Night/gamma.png",
      "Bali/Beach/beta.png",
      "Bali/Empty/",
      "Bali/alpha.png",
    ]);
  });

  it("copies an asset in two folders of the subtree into both, and counts both", async () => {
    const bali = await createFolder(library, "Bali", null);
    const beach = await createFolder(library, "Beach", bali);
    await addToFolder(library, [idOf("alpha")], bali);
    await addToFolder(library, [idOf("alpha")], beach);

    const seen: FolderExportProgress[] = [];
    const report = await exportFolder(library, bali, out, (progress) => seen.push(progress));

    expect(report.exported).toBe(2);
    expect(await tree(out)).toEqual([
      "Bali/",
      "Bali/Beach/",
      "Bali/Beach/alpha.png",
      "Bali/alpha.png",
    ]);
    expect(seen.at(0)).toEqual({ done: 0, total: 2 });
    expect(seen.at(-1)).toEqual({ done: 2, total: 2 });
  });

  it("leaves the trash behind", async () => {
    const bali = await createFolder(library, "Bali", null);
    await addToFolder(library, [idOf("alpha"), idOf("beta")], bali);
    await trashAssets(library, [idOf("beta")]);

    const report = await exportFolder(library, bali, out);

    expect(report.exported).toBe(1);
    expect(await tree(out)).toEqual(["Bali/", "Bali/alpha.png"]);
  });

  it("makes a new directory beside one of the same name, never into it", async () => {
    const bali = await createFolder(library, "Bali", null);
    await addToFolder(library, [idOf("alpha")], bali);

    await exportFolder(library, bali, out);
    const again = await exportFolder(library, bali, out);

    expect(again.directory).toBe("Bali (2)");
    expect(again.renamed).toBe(0);
    expect(await tree(out)).toEqual(["Bali (2)/", "Bali (2)/alpha.png", "Bali/", "Bali/alpha.png"]);
  });

  it("refuses a folder the library does not have", async () => {
    await expect(exportFolder(library, 9999, out)).rejects.toMatchObject({
      code: "unknown_folder",
    });
  });
});
