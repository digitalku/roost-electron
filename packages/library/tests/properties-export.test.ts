// roost-props (temporary): tests for Export file properties… (ADR-0081),
// removed with it.
import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssetId } from "@roost/core";
import {
  addComment,
  addToFolder,
  attachSubtitle,
  createFolder,
  exportFolder,
  exportFolderProperties,
  importInto,
  Library,
  type PropertiesDocument,
  type PropertiesExportProgress,
  renameAsset,
  setNote,
  setSource,
  tagAdd,
  trashAssets,
} from "@roost/library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CUE = "1\n00:00:01,000 --> 00:00:02,000\nHello.\n";
const NOW = new Date(2026, 11, 13, 10, 0, 0);

describe("exporting a folder's file properties (ADR-0081, temporary)", () => {
  let dir: string;
  let library: Library;
  let ids: AssetId[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "roost-properties-"));
    const films = join(dir, "films");
    const subs = join(dir, "subs");
    await mkdir(films, { recursive: true });
    await mkdir(subs, { recursive: true });
    // Distinct bytes each, or an import counts the second a duplicate.
    const names = ["film-a.mp4", "film-b.mp4", "clip.mp4", "other.mkv", "photo.jpg", "gone.mp4"];
    for (const [index, name] of names.entries()) {
      await writeFile(join(films, name), Buffer.alloc(1000 + index * 10, 0x41 + index));
    }
    // No film beside them, so nothing attaches them on import.
    await writeFile(join(subs, "track-one.srt"), `${CUE}one\n`);
    await writeFile(join(subs, "track-en.srt"), `${CUE}english\n`);
    await writeFile(join(subs, "track-two.srt"), `${CUE}two\n`);
    await writeFile(join(subs, "track-web.vtt"), `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nweb\n`);

    library = await Library.create(join(dir, "library"), "test");
    await importInto(library, [films, subs]);
    ids = library.db.repo.allIds();
  });

  afterEach(async () => {
    await library.close();
    await rm(dir, { recursive: true, force: true });
  });

  const idOf = (name: string): AssetId => {
    const id = ids.find((each) => library.db.repo.findAsset(each)?.name === name);
    if (id === undefined) throw new Error(`no asset named ${name}`);
    return id;
  };

  const idName = (id: AssetId): string | undefined => library.db.repo.findAsset(id)?.name;

  /** Every file under `root`, relative and `/`-separated, sorted. */
  const filesUnder = async (root: string): Promise<string[]> =>
    (await readdir(root, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) =>
        [entry.parentPath.slice(root.length + 1), entry.name].filter(Boolean).join("/"),
      )
      .sort();

  const readDocument = async (directory: string): Promise<PropertiesDocument> =>
    JSON.parse(await readFile(join(directory, "roost-properties.json"), "utf8"));

  /** Every journal file's bytes, to say nothing was appended. */
  const journal = async (): Promise<Record<string, string>> => {
    const root = join(dir, "library", "journal");
    const out: Record<string, string> = {};
    for (const name of await readdir(root)) out[name] = await readFile(join(root, name), "utf8");
    return out;
  };

  /**
   * Bali holds two films of one name (a collision), a photo also in Beach, a
   * trashed film; Beach/Night a clip; Empty nothing. `other` is elsewhere.
   */
  const bali = async (): Promise<number> => {
    await renameAsset(library, idOf("film-a"), "film");
    await renameAsset(library, idOf("film-b"), "film");
    ids = library.db.repo.allIds();
    const [first, second] = ids
      .filter((id) => library.db.repo.findAsset(id)?.name === "film")
      .sort() as [AssetId, AssetId];
    const root = await createFolder(library, "Bali", null);
    const beach = await createFolder(library, "Beach", root);
    const night = await createFolder(library, "Night", beach);
    await createFolder(library, "Empty", root);
    await addToFolder(library, [first, second, idOf("photo"), idOf("gone")], root);
    await addToFolder(library, [idOf("photo")], beach);
    await addToFolder(library, [idOf("clip")], night);
    await addToFolder(library, [idOf("other")], await createFolder(library, "Elsewhere", null));
    await trashAssets(library, [idOf("gone")]);
    return root;
  };

  it("lists every live file under the name Export folder… gave it", async () => {
    const folder = await bali();
    await exportFolder(library, folder, join(dir, "copied"));

    const seen: PropertiesExportProgress[] = [];
    const report = await exportFolderProperties(
      library,
      folder,
      join(dir, "props"),
      (progress) => seen.push(progress),
      NOW,
    );

    expect(report).toEqual({
      directory: "Bali properties",
      files: 5,
      subtitles: 0,
      missing: 0,
      failed: 0,
    });
    const document = await readDocument(join(dir, "props", "Bali properties"));
    const paths = document.files.map((file) => file.path);
    // The photo twice, the trash left out, the collision numbered as on disk.
    expect([...paths].sort()).toEqual(await filesUnder(join(dir, "copied", "Bali")));
    expect([...paths].sort()).toEqual([
      "Beach/Night/clip.mp4",
      "Beach/photo.jpg",
      "film (2).mp4",
      "film.mp4",
      "photo.jpg",
    ]);
    // The walk's order: the folder's own files before its subfolders'.
    expect(paths.slice(3)).toEqual(["Beach/photo.jpg", "Beach/Night/clip.mp4"]);
    expect(seen.at(0)).toEqual({ done: 0, total: 5 });
    expect(seen.at(-1)).toEqual({ done: 5, total: 5 });

    expect(document).toMatchObject({
      format: "roost-file-properties",
      version: 1,
      folder: "Bali",
    });
    expect(document.exported).toMatch(/^2026-12-13T10:00:00[+-]\d{2}:\d{2}$/);
    // The same bytes under both films' names: each has its own size and hash.
    for (const file of document.files) {
      const name = file.path.split("/").at(-1) ?? "";
      const copied = await readFile(join(dir, "copied", "Bali", file.path));
      expect(file.size, name).toBe(copied.length);
      expect(file.content_hash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("lists a file the library lost under its size in the index, and names the rest as Export folder… did", async () => {
    const folder = await bali();
    const films = ids.filter((id) => library.db.repo.findAsset(id)?.name === "film").sort();
    const lost = films[0] as AssetId;
    await unlink(library.storage.locate(lost, "mp4"));
    await exportFolder(library, folder, join(dir, "copied"));

    const report = await exportFolderProperties(library, folder, join(dir, "props"), () => {}, NOW);

    expect(report.missing).toBe(1);
    const document = await readDocument(join(dir, "props", "Bali properties"));
    const present = document.files.filter((file) => file.size !== 1000 && file.size !== 1010);
    const films2 = document.files.filter((file) => file.path.startsWith("film"));
    // The film still there took `film.mp4`, as its copy did, the lost one
    // taking no name; the lost one is listed with what the index says.
    expect(films2.map((file) => file.path)).toEqual(["film.mp4", "film.mp4"]);
    expect(films2.map((file) => file.size).sort()).toEqual([1000, 1010]);
    expect(
      document.files
        .filter((file) => file.path !== "film.mp4")
        .map((file) => file.path)
        .sort(),
    ).toEqual(
      (await filesUnder(join(dir, "copied", "Bali"))).filter((path) => path !== "film.mp4"),
    );
    expect(present.length).toBe(3);
  });

  it("writes the tags sorted, the source, the note and the timeline in order", async () => {
    const folder = await createFolder(library, "Bali", null);
    const film = idOf("clip");
    const plain = idOf("photo");
    await addToFolder(library, [film, plain], folder);
    await tagAdd(library, [film], ["holiday", "Beach", "at night"]);
    await setSource(library, [film], "https://example.com/post/1");
    await setNote(library, [film], "Shot from the boat.");
    await addComment(library, film, null, "ask for the raw file");
    await addComment(library, film, 91_500, "the cut lands early");
    await addComment(library, film, null, "and the music\nlicence");
    await addComment(library, film, 12_000, "wide shot starts");

    await exportFolderProperties(library, folder, join(dir, "props"), () => {}, NOW);

    const document = await readDocument(join(dir, "props", "Bali properties"));
    const byPath = new Map(document.files.map((file) => [file.path, file]));
    expect(byPath.get("clip.mp4")).toMatchObject({
      tags: ["Beach", "at night", "holiday"],
      source: "https://example.com/post/1",
      note: "Shot from the boat.",
      timeline: [
        { at_ms: 12_000, text: "wide shot starts" },
        { at_ms: 91_500, text: "the cut lands early" },
        { at_ms: null, text: "ask for the raw file" },
        { at_ms: null, text: "and the music\nlicence" },
      ],
      subtitles: [],
    });
    // A file with nothing written on it is listed all the same.
    expect(byPath.get("photo.jpg")).toMatchObject({
      tags: [],
      source: null,
      note: null,
      timeline: [],
      subtitles: [],
    });
    expect(Object.keys(byPath.get("photo.jpg") ?? {})).toEqual([
      "path",
      "size",
      "content_hash",
      "tags",
      "source",
      "note",
      "timeline",
      "subtitles",
    ]);
  });

  it("writes each subtitle named after its video, beside it, once per video", async () => {
    const root = await createFolder(library, "Bali", null);
    const beach = await createFolder(library, "Beach", root);
    await renameAsset(library, idOf("film-a"), "film");
    await renameAsset(library, idOf("other"), "film");
    ids = library.db.repo.allIds();
    const [mp4, mkv] = [
      ids.find((id) => library.db.repo.findAsset(id)?.ext === "mp4" && idName(id) === "film"),
      ids.find((id) => library.db.repo.findAsset(id)?.ext === "mkv"),
    ] as [AssetId, AssetId];
    const clip = idOf("clip");
    await addToFolder(library, [mp4, mkv], root);
    await addToFolder(library, [clip], beach);

    // One track on `film.mp4`, with a language that one track does not need.
    await attachSubtitle(library, mp4, idOf("track-one"), { lang: "id" });
    // Another on `film.mkv`: the same stem, so the second is numbered.
    await attachSubtitle(library, mkv, idOf("track-two"));
    // Three on the clip: a language, then two without, one of them WebVTT;
    // and track-one again, which captions two videos.
    await attachSubtitle(library, clip, idOf("track-en"), { lang: "en" });
    await attachSubtitle(library, clip, idOf("track-two"));
    await attachSubtitle(library, clip, idOf("track-web"));
    await attachSubtitle(library, clip, idOf("track-one"));

    const report = await exportFolderProperties(library, root, join(dir, "props"), () => {}, NOW);

    const top = join(dir, "props", "Bali properties");
    const document = await readDocument(top);
    const byPath = new Map(document.files.map((file) => [file.path, file.subtitles]));
    // `film.mp4` and `film.mkv` meet at `film.srt`; whichever the walk reaches
    // second (the order is the ids') is numbered.
    const films = [byPath.get("film.mp4"), byPath.get("film.mkv")];
    expect(films.flat().sort()).toEqual(["film.2.srt", "film.srt"]);
    expect(byPath.get("Beach/clip.mp4")).toEqual([
      "Beach/clip.en.srt",
      "Beach/clip.srt",
      "Beach/clip.2.vtt",
      "Beach/clip.3.srt",
    ]);
    expect(report.subtitles).toBe(6);
    expect(await filesUnder(top)).toEqual([
      "Beach/clip.2.vtt",
      "Beach/clip.3.srt",
      "Beach/clip.en.srt",
      "Beach/clip.srt",
      "film.2.srt",
      "film.srt",
      "roost-properties.json",
    ]);
    const mp4Track = byPath.get("film.mp4")?.[0] ?? "";
    expect(await readFile(join(top, mp4Track), "utf8")).toBe(`${CUE}one\n`);
    expect(await readFile(join(top, "Beach", "clip.3.srt"), "utf8")).toBe(`${CUE}one\n`);
    expect(await readFile(join(top, "Beach", "clip.2.vtt"), "utf8")).toContain("WEBVTT");
  });

  it("leaves a trashed track out", async () => {
    const folder = await createFolder(library, "Bali", null);
    const clip = idOf("clip");
    await addToFolder(library, [clip], folder);
    await attachSubtitle(library, clip, idOf("track-en"), { lang: "en" });
    await attachSubtitle(library, clip, idOf("track-two"));
    await trashAssets(library, [idOf("track-en")]);

    await exportFolderProperties(library, folder, join(dir, "props"), () => {}, NOW);

    const document = await readDocument(join(dir, "props", "Bali properties"));
    // One live track left, so the plain name.
    expect(document.files[0]?.subtitles).toEqual(["clip.srt"]);
  });

  it("journals nothing and makes a new directory beside one already there", async () => {
    const folder = await bali();
    await tagAdd(library, [idOf("clip")], ["x"]);
    const before = await journal();

    const first = await exportFolderProperties(library, folder, join(dir, "props"), () => {}, NOW);
    const second = await exportFolderProperties(library, folder, join(dir, "props"), () => {}, NOW);

    expect(first.directory).toBe("Bali properties");
    expect(second.directory).toBe("Bali properties (2)");
    expect(await journal()).toEqual(before);
  });

  it("lists nothing for an empty folder, and refuses one the library does not have", async () => {
    const folder = await createFolder(library, "Empty", null);
    const report = await exportFolderProperties(library, folder, join(dir, "props"), () => {}, NOW);
    expect(report.files).toBe(0);
    expect((await readDocument(join(dir, "props", "Empty properties"))).files).toEqual([]);

    await expect(exportFolderProperties(library, 9999, join(dir, "props"))).rejects.toMatchObject({
      code: "unknown_folder",
    });
  });
});
