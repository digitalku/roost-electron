import type { FolderRow } from "@roost/core";
import { type Facets, NO_FACETS, placeFolder, quoteValue } from "@roost/search";
import { childrenById, descendants, orderTree } from "./folder-tree.js";
import { type Library, nowUnix } from "./library.js";
import { LibraryFolders } from "./search.js";

/**
 * Everything a navigation pane shows, in one read.
 *
 * Assembled here rather than in each frontend for two reasons. The counts and
 * the folder tree come from three statements that only make sense together —
 * and, less obviously, **each entry carries the RQL query that selects it**. A
 * frontend building `tag:Some Name` by concatenation would be a second, worse
 * implementation of the grammar; `quoteValue` is the one that exists.
 */

/**
 * A fixed row at the top of the navigation pane.
 *
 * These carry a query like every other row, for the same reason: the renderer
 * never assembles RQL. "All assets" carries the empty string, which is the
 * engine's word for the whole library rather than a term in the grammar.
 */
export interface PlaceEntry {
  readonly id: string;
  readonly name: string;
  readonly query: string;
  /**
   * `null` where a count would be a query nobody asked for.
   *
   * Trash is the exception, and the count is what makes it worth a row
   * (`UI_SPEC.md` §4.1): an empty trash and a trash holding four hundred assets
   * look identical without one, and the second is the state somebody needs to
   * be told about.
   */
  readonly count: number | null;
  /**
   * How many filled stars this row draws, or `null` for a row that is not a
   * rating.
   *
   * A number rather than a rendered label, because a glyph is a decision the
   * frontend makes: the CLI prints `3 stars`, and drawing three of something is
   * what a window does with the same fact. `0` is the unrated row, which is not
   * a rating of zero — the schema has no such value (`DATA_MODEL.md`).
   */
  readonly stars: number | null;
}

export interface FolderEntry {
  readonly id: number;
  readonly parentId: number | null;
  readonly name: string;
  /** Slash-separated path from the root, which is what `folder:` matches. */
  readonly path: string;
  /**
   * The query selecting this folder — `folder:` or `infolder:` depending on
   * *Show subfolder contents* (ADR-0036, ADR-0019).
   */
  readonly query: string;
  /**
   * Every live asset in this folder and beneath it, each once, **whatever
   * *Show subfolder contents* says** (ADR-0036 §3.3, amended 2026-10-01).
   *
   * It is what the folder holds rather than what its row's query draws, as a
   * file manager counts a folder. It is also what **Delete folder…** asks
   * about, since ticking its box trashes the subtree (ADR-0033 §3.3).
   */
  readonly count: number;
}

export interface TagEntry {
  readonly name: string;
  /** `null` for a tag in no group; a sidebar shows those last. */
  readonly group: string | null;
  readonly query: string;
  readonly count: number;
}

/**
 * One extension the library actually holds (ADR-0035).
 *
 * The **Types** facet's vocabulary. It carries no query, unlike every other
 * entry here, and the difference is the point: a facet is `OR`ed with the other
 * values chosen beside it, so what selects it depends on what else is ticked.
 * The engine composes that from `ext` when the bar asks; nothing here can.
 */
export interface TypeEntry {
  /** Lowercased and without a dot, as the schema stores it. `""` for none. */
  readonly ext: string;
  readonly count: number;
}

export interface SmartFolderEntry {
  readonly id: number;
  readonly parentId: number | null;
  readonly name: string;
  /** The saved query itself, which is the whole point of a smart folder. */
  readonly query: string;
}

export interface Sidebar {
  readonly places: PlaceEntry[];
  /**
   * One row per star, then unrated — six, always.
   *
   * The pane stopped drawing these on 2026-09-07 (ADR-0035) and they are still
   * here, because the filter bar that replaced them needs the same six counts.
   * What moved is where they are shown, not what the engine answers.
   */
  readonly ratings: PlaceEntry[];
  readonly folders: FolderEntry[];
  /** Every tag, for the bar's Tags facet and the inspector's suggestions. */
  readonly tags: TagEntry[];
  /** Every extension the library holds, commonest first (ADR-0035). */
  readonly types: TypeEntry[];
  readonly smartFolders: SmartFolderEntry[];
  /**
   * The query for what the last import found already here (ADR-0075 §3.1),
   * which the duplicates dialog's *Show them* opens. Not a row: the pane draws
   * nothing for it. Here so that the window writes no RQL (`UI_SPEC.md` §4.1)
   * and can tell when it is in that place, as it tells Recent.
   */
  readonly found: string;
}

/** {@link Sidebar.found}. */
export const FOUND_QUERY = "is:found";

/** One snapshot of the navigation tree. */
export function readSidebar(library: Library): Sidebar {
  const repo = library.db.repo;
  // Depth-first, so a row is followed by its own subtree: the pane indents
  // these and a flat listing would draw a tree that is not one.
  const rows = orderTree(repo.folders());
  const byId = new Map(rows.map((row) => [row.id, row]));
  const counts = subtreeCounts(rows, repo.folderCounts(), repo.sharedMemberships());

  // Which term a folder row asks with (ADR-0036). The setting decides what is
  // *written*, never what a term means — a query saved months ago asks the
  // same question forever.
  const deep = library.settings.showSubfolderContents;

  const folders = rows.map((row) => {
    const path = pathOf(byId, row);
    return {
      id: row.id,
      parentId: row.parentId,
      name: row.name,
      path,
      query: `${deep ? "folder" : "infolder"}:${quoteValue(path)}`,
      count: counts.get(row.id) ?? 0,
    };
  });

  const tags = repo.tags().map(tagEntry);

  return {
    places: places(repo.trashedCount()),
    ratings: ratings(repo.ratingCounts()),
    folders,
    tags,
    types: repo.extCounts(),
    smartFolders: repo.smartFolders(),
    found: FOUND_QUERY,
  };
}

/**
 * The two vocabularies of the filter bar over one place (ADR-0035 §8, §9).
 *
 * `null` in either is the library's own list, from {@link readSidebar}.
 */
export interface FacetVocabulary {
  readonly tags: TagEntry[] | null;
  readonly types: TypeEntry[] | null;
}

/**
 * What the Tags and Types menus offer over `place`, given what is ticked, or
 * `null` when both are the library's lists.
 *
 * `place` is what the bar does not own, as `query:split` hands it over.
 *
 * - **A folder** (§8): both menus list what its live assets hold, counted
 *   there, at the place's own depth — `folder:` the subtree, each asset once,
 *   `infolder:` the folder alone — with the path resolved as the grid's query
 *   resolves it.
 * - **The *All* rule with anything ticked** (§9), in a folder or over the whole
 *   library: Tags counts only the assets that pass every ticked filter, so the
 *   number beside a tag is what the grid would hold with it ticked too, and a
 *   tag none of them carries is not listed. Types is not narrowed by it.
 *
 * Every other place — a smart folder, a search — keeps the library's lists: it
 * can be any query, and counting under one costs whatever that query costs.
 */
export function readFacetVocabulary(
  library: Library,
  place: string,
  facets: Facets = NO_FACETS,
): FacetVocabulary | null {
  const whole = place.trim() === "";
  const folder = placeFolder(place);
  if (!whole && folder === undefined) return null;

  const narrowed =
    facets.tagRule === "all" &&
    (facets.tags.length > 0 || facets.stars.length > 0 || facets.unrated || facets.exts.length > 0);
  if (whole && !narrowed) return null;

  const resolver = new LibraryFolders(library);
  const folders =
    folder === undefined
      ? null
      : folder.field === "folder"
        ? resolver.subtree(folder.value)
        : resolver.only(folder.value);
  const repo = library.db.repo;

  const tags = narrowed
    ? repo.tagsAmong({
        folders,
        tags: facets.tags,
        stars: facets.stars,
        unrated: facets.unrated,
        exts: facets.exts,
      })
    : folders === null
      ? null
      : repo.tagsIn(folders);
  return {
    tags: tags === null ? null : tags.map(tagEntry),
    types: folders === null ? null : repo.extCountsIn(folders),
  };
}

function tagEntry(tag: { name: string; group: string | null; count: number }): TagEntry {
  return {
    name: tag.name,
    group: tag.group,
    query: `tag:${quoteValue(tag.name)}`,
    count: tag.count,
  };
}

/** How far back "Recent" reaches, in days (`UI_SPEC.md` §4.1). */
const RECENT_DAYS = 7;

/**
 * The fixed rows.
 *
 * "Recent" is a **date computed here**, not a relative term in the grammar.
 * RQL has no `imported:>7d`, and adding one would be a grammar change. The
 * grammar is frozen by compatibility (`DATA_MODEL.md` §3) — forward-only since
 * the two-implementation requirement was retired, so the cost is that a smart
 * folder written by this build would not parse in an older one. A date the
 * engine computes costs nothing at all, which is why this one is not a term. The consequence is that the query goes stale at midnight UTC; the
 * sidebar is re-read whenever the library changes, and a day-old boundary on a
 * seven-day window is not a wrong answer.
 *
 * "Trash" carries `is:trashed` and nothing else, because that is all it is: the
 * scoping in `@roost/search` hides trashed assets from every other query, and
 * naming the flag is what opts this one out (ADR-0022). It is a place rather
 * than a mode, so nothing in the grid, the toolbar, or the renderer has to
 * learn that Trash exists.
 *
 * "No folder" sits above Untagged, as Eagle's *Uncategorized* does, and carries
 * no count for the reason Untagged carries none: proving a library has nothing
 * unfiled walks every asset, and the sidebar is re-read on every change
 * (ADR-0068).
 *
 */
function places(trashed: number): PlaceEntry[] {
  const since = new Date((nowUnix() - RECENT_DAYS * 86_400) * 1000).toISOString().slice(0, 10);
  return [
    { id: "all", name: "All assets", query: "", count: null, stars: null },
    { id: "recent", name: "Recent", query: `imported:>${since}`, count: null, stars: null },
    { id: "unfiled", name: "No folder", query: "is:unfiled", count: null, stars: null },
    { id: "untagged", name: "Untagged", query: "is:untagged", count: null, stars: null },
    { id: "trash", name: "Trash", query: "is:trashed", count: trashed, stars: null },
  ];
}

/**
 * A section of its own, under Places (`UI_SPEC.md` §4.1).
 *
 * **Each row matches one rating, not "this many and up".** Five nested rows
 * would have counts adding up to more than the library holds, and *how many
 * five-star assets are there* is the question a sidebar can answer at a glance.
 * `rating:>=4` is one term in the search field for the other question.
 *
 * They carry counts for the reason Trash does: the number is what makes the row
 * worth having. A star with none is still drawn — a row that appears and
 * vanishes with state nothing on screen shows is a row people misread — and it
 * says `0`.
 *
 * **Unrated is the sixth row, and it is not a rating of zero.** The schema has
 * no zero (`DATA_MODEL.md`): `NULL` is unrated, which is why the row carries
 * `is:unrated` rather than `rating:0`. It sits last because the five above it
 * are a scale and it is not on it — and it is the row that answers *what have I
 * not sorted yet*, which is the question a rating section is opened for.
 */
function ratings(counts: readonly { rating: number | null; count: number }[]): PlaceEntry[] {
  const counted = new Map(counts.map((row) => [row.rating, row.count]));
  const rated = [5, 4, 3, 2, 1].map((rating) => ({
    id: `rating-${rating}`,
    name: rating === 1 ? "1 star" : `${rating} stars`,
    query: `rating:${rating}`,
    count: counted.get(rating) ?? 0,
    stars: rating,
  }));
  return [
    ...rated,
    {
      id: "rating-none",
      name: "No stars",
      query: "is:unrated",
      count: counted.get(null) ?? 0,
      stars: 0,
    },
  ];
}

/** Depth past which a folder path is treated as corrupt rather than deep. */
const MAX_PATH_DEPTH = 64;

/**
 * `Design/Brand/Icons` for a folder called `Icons`.
 *
 * A cycle is corruption rather than a shape the editing commands can produce,
 * but the depth bound means a corrupt row costs a truncated path instead of a
 * hang.
 */
function pathOf(byId: ReadonlyMap<number, FolderRow>, row: FolderRow): string {
  const segments = [row.name];
  let current = row.parentId;
  for (let depth = 0; depth < MAX_PATH_DEPTH && current !== null; depth += 1) {
    const parent = byId.get(current);
    if (parent === undefined) break;
    segments.push(parent.name);
    current = parent.parentId;
  }
  return segments.reverse().join("/");
}

/**
 * Live assets in each folder and everything under it, each asset once.
 *
 * `folder:` matches the subtree and finds an asset once however many of its
 * folders are in it, so a count that summed the folders would say more than
 * the grid draws. The sum is right for every asset in one folder; an asset in
 * several is counted again under every folder above two of them, and that is
 * taken back here.
 */
function subtreeCounts(
  rows: readonly FolderRow[],
  direct: ReadonlyMap<number, number>,
  shared: readonly (readonly number[])[],
): Map<number, number> {
  const children = childrenById(rows);
  const counts = new Map<number, number>();
  for (const row of rows) {
    let total = 0;
    for (const id of descendants(children, [row.id])) total += direct.get(id) ?? 0;
    counts.set(row.id, total);
  }

  const parents = new Map(rows.map((row) => [row.id, row.parentId]));
  for (const folders of shared) {
    const holding = new Map<number, number>();
    for (const folder of folders) {
      // The `walked` check is `descendants`' `seen` set, from the other end: a
      // hand-edited journal can describe a cycle.
      const walked = new Set<number>();
      for (let at: number | null | undefined = folder; at != null; at = parents.get(at)) {
        if (walked.has(at)) break;
        walked.add(at);
        holding.set(at, (holding.get(at) ?? 0) + 1);
      }
    }
    for (const [folder, held] of holding) {
      if (held > 1) counts.set(folder, (counts.get(folder) ?? 0) - (held - 1));
    }
  }
  return counts;
}
