import {
  bad,
  type Checked,
  isRecord,
  ok,
  readAssetId,
  readAssetIdArray,
  readBoolean,
  readInteger,
  readNonEmpty,
  readNullable,
  readOneOf,
  readString,
  readStringArray,
  within,
} from "./checked.js";
import type {
  AssetPage,
  LibraryStats,
  LibrarySummary,
  QueryCheck,
  Take,
  WireAbout,
  WireAssetDetail,
  WireCreated,
  WireCursor,
  WireDeriveFailures,
  WireDeriveStatus,
  WireEagleReport,
  WireEagleSurvey,
  WireExportReport,
  WireFacets,
  WireFacetVocabulary,
  WireFiled,
  WireFolderCover,
  WireFolderDeleted,
  WireFolderExportReport,
  WireFolderPropertiesReport, // roost-props (temporary): ADR-0081.
  WireImportReport,
  WireInstallOutcome,
  WireLeftFolder,
  WirePasted,
  WireReceived,
  WireRecentLibrary,
  WireReclaimable,
  WireRemoteFound,
  WireRemoteStatus,
  WireRemoval,
  WireSelectionSummary,
  WireSettings,
  WireSidebar,
  WireSort,
  WireSplitQuery,
  WireStars,
  WireSubtitlesAdded,
  WireTagList,
  WireTagRule,
  WireText,
  WireTextSaved,
  WireThumbnailChosen,
  WireTransferReport,
  WireWhereabouts,
} from "./dto.js";
import {
  type HandoffCost,
  IMPORT_SUBJECTS,
  type ImportSubject,
  INSTALLABLE_BACKENDS,
  type InstallableBackend,
  SECTIONS,
  SORT_KEYS,
  type SortKey,
  STARS,
  TAG_RULES,
  TAKES,
  THUMBNAIL_SOURCES,
  type ThumbnailSource,
  VIEW_PLACES,
  type ViewPlace,
} from "./dto.js";

/**
 * Every request the renderer can make, and what each one answers with.
 *
 * Adding a command means adding a member here, its response, its validator, and
 * its handler — **in one change**, because the mapped type below does not
 * compile without all four (ADR-0007). Members arrive with the feature that
 * needs them; a contract written ahead of its handlers is a contract that
 * describes something nobody built.
 */
export type Request =
  /**
   * Open an existing library. Refused if the directory holds no `library.json`.
   *
   * `password` only for a library that has one (ADR-0071): the first open is
   * sent without it, and `password_required` is what tells the window to ask.
   * It is checked by the engine and kept by nobody.
   */
  | { readonly type: "library:open"; readonly path: string; readonly password?: string }
  /**
   * Create a library called `name` inside `parent`, and open it.
   *
   * The two are sent apart rather than joined, because joining them is path
   * work and the renderer has no `node:path` — nor any business doing it. The
   * engine composes `<parent>/<name>.roost` and validates the name on the way
   * (ADR-0014).
   */
  | { readonly type: "library:create"; readonly parent: string; readonly name: string }
  /** The library this engine currently holds, if any. */
  | { readonly type: "library:current" }
  /**
   * The libraries this machine has opened, pinned first and then newest.
   *
   * Application state rather than library state, for the plainest of the three
   * reasons ADR-0019 gives: this list is what *finds* a library, so it cannot
   * live inside one.
   */
  | { readonly type: "recent:list" }
  /** Drops one entry from the recent list, and answers with what is left. */
  | { readonly type: "recent:forget"; readonly root: string }
  /** Pins or unpins one entry. A pinned entry is never evicted by the limit. */
  | { readonly type: "recent:pin"; readonly root: string; readonly pinned: boolean }
  /** Release the library, its journal, and its lock. */
  | { readonly type: "library:close" }
  /**
   * Rename the open library: its folder, which is its name (ADR-0056).
   *
   * The name alone, like `library:create`: the engine keeps the folder where it
   * is and composes `<name>.roost` beside it. It closes the library, renames
   * the folder, and opens it again, and every window hears `library:renamed`.
   */
  | { readonly type: "library:rename"; readonly name: string }
  /**
   * Set, change or remove the open library's password (ADR-0071 §3.3).
   *
   * `current` is the password it has now, required when it has one; `next` of
   * `null` removes it. Answers with the summary, whose `hasPassword` the `☰`
   * reads to offer Set or Change and Remove.
   */
  | {
      readonly type: "library:setPassword";
      readonly current?: string;
      readonly next: string | null;
    }
  /**
   * Whether `password` is the open library's (ADR-0072 §3.5).
   *
   * Asked by **main**, for a phone pairing, and answered by the engine with the
   * same check opening the library makes. A window is refused it: main's route
   * drops it, because a window has nothing to pair.
   */
  | { readonly type: "library:checkPassword"; readonly password: string }
  /**
   * Sharing the open library on the local network (ADR-0072 §3.1): what the
   * dialog draws, ticking the box, and unpairing a device. Answered by main,
   * which holds the listener.
   */
  | { readonly type: "remote:status" }
  | { readonly type: "remote:share"; readonly on: boolean }
  | { readonly type: "remote:revoke"; readonly device: string }
  /**
   * Looks for a Roost sharing a library at an address somebody typed
   * (ADR-0074 §3.2), and puts what it finds in the recent list. Answered by
   * main. Opening it is then `library:open` with the `root` it answers, which
   * asks for the password as a library here does.
   */
  | { readonly type: "remote:find"; readonly address: string }
  /**
   * End the application (ADR-0028).
   *
   * Here because the window has no menu bar on Linux or Windows and Quit has to
   * come from somewhere. It answers `null` and the reply is never seen: the
   * process is on its way out.
   */
  | { readonly type: "app:quit" }
  /**
   * What this build is, for the About dialog (ADR-0038 §5.1).
   *
   * Answered by **main**: the version belongs to the application rather than to
   * any library, and it is readable from a window with no library open — which
   * is where somebody looking for the support address most often is.
   */
  | { readonly type: "app:about" }
  /** The counts behind the library view. */
  | { readonly type: "library:stats" }
  /** The navigation pane: places, folders, smart folders, tags. */
  | { readonly type: "library:sidebar" }
  /**
   * One page of the grid.
   *
   * `query` is RQL, or empty for the whole library — the engine decides what
   * empty means, because two frontends deciding separately is how they come to
   * disagree. `after` is a cursor a previous page handed back, or `null` to
   * start at the newest asset.
   */
  | {
      readonly type: "assets:page";
      readonly query: string;
      readonly limit: number;
      readonly after: WireCursor | null;
      /**
       * The order to page in, or `null` for the default — newest first
       * (ADR-0039).
       *
       * Explicit rather than read from the library's settings here, because a
       * cursor belongs to the order it was handed out under: a page that took
       * the order from a preference could be resumed against a different one
       * the moment another window changed it.
       */
      readonly sort: WireSort | null;
    }
  /**
   * How many assets a query matches.
   *
   * Separate from a page because it is separate work: a page is one screen and
   * a count is every row. The status bar asks for it once per query, not once
   * per scroll.
   */
  | { readonly type: "assets:count"; readonly query: string }
  /**
   * Where each of these assets is filed, for the cards of the `is:found` place
   * (ADR-0075 §3.5). The window asks for the cards it holds, a page at a time,
   * and in no other place.
   */
  | { readonly type: "assets:whereabouts"; readonly ids: readonly string[] }
  /**
   * Whether a query parses, and where it stopped.
   *
   * The renderer cannot answer this itself: the grammar lives in
   * `@roost/search`, and the renderer's only import is the contract. A half
   * typed query is checked here rather than being sent to the grid and
   * bouncing (`UI_SPEC.md` §5).
   */
  | { readonly type: "query:check"; readonly query: string }
  /**
   * A query, read as somewhere to look plus the three facets the bar draws
   * (ADR-0035).
   *
   * The renderer cannot answer this either, and for a stronger reason than
   * `query:check`: reading a query means knowing the grammar, and there is one
   * implementation of it. The bar sends the string it holds and draws what
   * comes back.
   */
  | { readonly type: "query:split"; readonly query: string }
  /**
   * The query a place and a set of facets spell.
   *
   * The other half of `query:split`, and the reason the bar never concatenates
   * anything: it changes one field of the structure it was given and asks what
   * that says. Also how a sidebar row keeps the filters standing — the row's
   * own query is the new `place`.
   */
  | { readonly type: "query:join"; readonly place: string; readonly facets: WireFacets }
  /**
   * The same query, asking at the other depth (ADR-0036).
   *
   * *Show subfolder contents* rewrites the folder term the query names —
   * `folder:Design` to `infolder:Design` and back — and returns a query naming
   * no folder **unchanged, byte for byte**. The bar sends the string it holds
   * for the same reason `query:join` exists: the grammar has one implementation
   * and the sandbox is not the place for a second.
   */
  | { readonly type: "query:subfolders"; readonly query: string; readonly on: boolean }
  /**
   * What the filter bar's Tags and Types menus offer over a place, given what
   * is ticked (ADR-0035 §8, §9): a folder's own lists, and under the *All* rule
   * the tags among the assets that pass every ticked filter.
   *
   * `place` is the split's own, and the engine decides whether it is a folder:
   * reading that takes the grammar, and the renderer has none. Asked while a
   * menu is open rather than at every change of place, because its cost is the
   * size of what it counts.
   */
  | { readonly type: "facets:vocabulary"; readonly place: string; readonly facets: WireFacets }
  /** This library's preferences (ADR-0019). */
  | { readonly type: "settings:read" }
  /**
   * Changes one or more preferences, and answers with all of them.
   *
   * Answers rather than acknowledges, because the write may not have reached
   * the disk — a library on read-only media keeps the setting for the session
   * (ADR-0019) — and the window should draw what the engine actually holds.
   */
  | {
      readonly type: "settings:write";
      /**
       * Whose view menu the six view keys change (ADR-0066): All assets' when
       * absent. The other keys belong to the library whatever this says.
       */
      readonly place?: ViewPlace;
      readonly showSubfolderContents?: boolean;
      readonly fitVideoToWindow?: boolean;
      readonly mediaVolume?: number;
      readonly mediaMuted?: boolean;
      readonly sortKey?: SortKey;
      readonly sortDescending?: boolean;
      readonly gridView?: string;
      readonly matchImageProportions?: boolean;
      readonly gridZooms?: Readonly<Record<string, number>>;
      readonly showFolders?: boolean;
      readonly showSidebar?: boolean;
      readonly showInspector?: boolean;
      readonly sidebarWidth?: number;
      readonly inspectorWidth?: number;
      readonly handOutByName?: boolean;
    }
  /**
   * Everything the inspector shows about one asset.
   *
   * `null` rather than a failure when the id is not in the library: a
   * selection can outlive the asset it points at — another window removed it,
   * or a rebuild dropped a row — and an empty inspector is the right answer to
   * that, not an error dialog.
   */
  | { readonly type: "asset:detail"; readonly id: string }
  /**
   * What a selection of several assets shares, and what it does not.
   *
   * Asked instead of `asset:detail` once more than one asset is selected. The
   * inspector cannot fetch a detail each: a selection is routinely hundreds of
   * rows, and what it draws is a summary of them rather than each of them.
   */
  | { readonly type: "asset:summary"; readonly ids: readonly string[] }
  /**
   * Set or clear a rating on every selected asset.
   *
   * `null` clears. Not zero: unrated and rated-zero are different states in the
   * schema, and a wire that could not say so would lose the difference
   * (`DATA_MODEL.md`).
   */
  | {
      readonly type: "asset:rate";
      readonly ids: readonly string[];
      readonly rating: number | null;
    }
  /**
   * `null` clears the note, and so does an all-whitespace one.
   *
   * Every asset in `ids` gets the same note (ADR-0048). Whether that replaces
   * notes that differ is asked in the window before this is sent.
   */
  | {
      readonly type: "asset:note";
      readonly ids: readonly string[];
      readonly note: string | null;
    }
  /**
   * Where the file came from (ADR-0030). `null` clears it, and so does an
   * all-whitespace value. Every asset in `ids` gets the same one (ADR-0048),
   * which is what twelve pictures saved from one post want.
   */
  | {
      readonly type: "asset:source";
      readonly ids: readonly string[];
      readonly url: string | null;
    }
  /**
   * Pin a video's thumbnail to a moment, or let it go back to the default
   * (ADR-0024 stage 4).
   *
   * `atMs` is milliseconds into the video; `null` restores the default frame,
   * which is not the first one — the backend takes a frame a tenth of the way
   * in, because a first frame tends to be a slate. Clearing is this request
   * with the value absent rather than a request of its own.
   *
   * The engine refuses it for anything that is not a video, and pinning the
   * moment it is already pinned to writes nothing.
   */
  | { readonly type: "asset:poster"; readonly id: string; readonly atMs: number | null }
  /**
   * A thumbnail somebody chose, for every asset in `ids` (ADR-0060), from an
   * image on the clipboard or one picked in a dialog.
   *
   * Answered in **main**, which reads the clipboard or shows the dialog and
   * sends the engine `asset:thumbnailSet` with a path. A bitmap on the
   * clipboard goes through a temporary file of main's, as a paste's does.
   */
  | {
      readonly type: "asset:thumbnail";
      readonly ids: readonly string[];
      readonly from: ThumbnailSource;
    }
  /**
   * Draws the image at `path` as the thumbnail of every asset in `ids`, in
   * place of the file's own (ADR-0060). The image is only read. Refused with
   * `not_a_picture` for a file nothing here can draw.
   *
   * Answers how many assets it was set on.
   */
  | {
      readonly type: "asset:thumbnailSet";
      readonly ids: readonly string[];
      readonly path: string;
    }
  /**
   * Gives every asset in `ids` its own thumbnail back (ADR-0060). Answers how
   * many had a chosen one.
   */
  | { readonly type: "asset:thumbnailClear"; readonly ids: readonly string[] }
  /**
   * Draws the file's own thumbnail again for every asset in `ids` (ADR-0064),
   * passing over one somebody chose. Answers how many were queued.
   */
  | { readonly type: "asset:thumbnailRefresh"; readonly ids: readonly string[] }
  /**
   * Creates an asset from text the window holds, under a name the user chose
   * (ADR-0026 §4).
   *
   * `text` may be empty, and usually is: **New file** asks for a name and
   * nothing else. Two empty files made deliberately are two assets in version
   * 2 — an id is minted rather than derived from the bytes (RL-13) — where
   * version 1 answered with the one empty file it already held.
   *
   * Answers the new asset's id.
   */
  | {
      readonly type: "asset:create";
      readonly name: string;
      readonly text: string;
      /**
       * The folder the new file joins, or `null` for none: the folder on
       * screen, as an import's is (ADR-0037 §2.3).
       */
      readonly folder: number | null;
    }
  /**
   * Reads the clipboard and does what its contents deserve (ADR-0026 §5).
   *
   * Answered in **main**: the clipboard is the desktop's, the renderer has no
   * ambient authority (invariant 11), and the engine has no shell. File paths
   * are imported, image bytes are imported under a synthesised name, text comes
   * back for a draft, and a URL is left alone — pasting never fetches.
   *
   * `folder` is the folder on screen, which pasted files and a pasted image
   * join as an import's do (ADR-0037 §2.3); `null` where none is.
   */
  | { readonly type: "clipboard:paste"; readonly take: Take; readonly folder: number | null }
  /**
   * Reads a text asset for the pane's own view (ADR-0070 §3.4): decoded by the
   * engine, at most 2 MiB, with what the file was when it was read.
   */
  | { readonly type: "asset:readText"; readonly id: string }
  /**
   * Writes edited text over a text asset's file, as UTF-8 with the mark and
   * line endings it was read with (ADR-0070 §3.4). Nothing is journalled.
   *
   * Refused with `changed_on_disk` when the file no longer has the `size` and
   * `mtimeMs` it was read with, unless `force` — *Save anyway*.
   */
  | {
      readonly type: "asset:saveText";
      readonly id: string;
      readonly text: string;
      readonly size: number;
      readonly mtimeMs: number;
      readonly bom: boolean;
      readonly crlf: boolean;
      readonly force: boolean;
    }
  /**
   * Imports files and attaches them to this asset as caption tracks
   * (ADR-0025).
   *
   * One request rather than an import followed by an attach: apart, the two
   * have a state between them — a track imported and not attached is a stray
   * text asset in the grid — and the renderer would have to learn the id of
   * something it only handed over a path to.
   *
   * Always **copied into the library**, which in version 2 is the only place an
   * asset's bytes can be (RL-19): the whole point of a track being an asset is
   * that it survives its source.
   *
   * Answers how many were attached. Files that are not subtitles are ignored
   * rather than refused, because the chooser can return a folder's worth.
   */
  | {
      readonly type: "asset:addSubtitle";
      readonly id: string;
      readonly paths: readonly string[];
    }
  /**
   * Detaches a caption track and moves it to the trash (ADR-0025, ADR-0022).
   *
   * One request because the window offers one gesture: a track somebody is
   * finished with is a file they are finished with, and leaving the `.srt`
   * behind in the grid as an ordinary text asset was the wrong half of the
   * answer.
   *
   * `Delete` means what it means everywhere else — the trash, which keeps the
   * row and is reversible. Nothing is emptied on a schedule.
   */
  | { readonly type: "asset:subtitleDelete"; readonly id: string; readonly track: string }
  /** Renames what the library shows. Nothing under `files/` is touched (RL-9). */
  | { readonly type: "asset:rename"; readonly id: string; readonly name: string }
  | {
      readonly type: "asset:tagAdd";
      readonly ids: readonly string[];
      readonly tags: readonly string[];
    }
  | {
      readonly type: "asset:tagRemove";
      readonly ids: readonly string[];
      readonly tags: readonly string[];
    }
  /**
   * Puts the selection in a folder, or takes it out of one.
   *
   * **By id, not by path.** A path is what the window draws and it is what RQL
   * names, but folder names are unique only among siblings — and a name holding
   * a `/` is still readable from a library written before that was refused
   * (`TODO.md`), so a path can be ambiguous in exactly the case an edit must
   * not be. The id is the folder.
   *
   * Both take the whole selection, like the tag pair above and for the same
   * reason (`UI_SPEC.md` §3.2): the panel edits the selection, and one request
   * is one journal batch. Adding an asset already in the folder and removing
   * one that is not are both no-ops in the engine, so neither caller has to
   * check first.
   */
  | {
      readonly type: "asset:folderAdd";
      readonly ids: readonly string[];
      readonly folder: number;
    }
  | {
      readonly type: "asset:folderRemove";
      readonly ids: readonly string[];
      readonly folder: number;
    }
  /**
   * `Delete` inside a folder (ADR-0067): each asset leaves the folder, and one
   * left in no folder goes to the trash. `subtree` is whether the grid draws
   * the folder's subfolders too, which the window knows from the filter bar's
   * split and the engine cannot.
   */
  | {
      readonly type: "assets:deleteInFolder";
      readonly ids: readonly string[];
      readonly folder: number;
      readonly subtree: boolean;
    }
  /** What `assets:deleteInFolder` would do, writing nothing. */
  | {
      readonly type: "assets:deleteInFolderPreview";
      readonly ids: readonly string[];
      readonly folder: number;
      readonly subtree: boolean;
    }
  /**
   * The folder tree's own three edits (ADR-0033).
   *
   * Separate from the membership pair above because they are about the shelf
   * rather than about what is on it: `folder:create` makes one, `folder:rename`
   * changes what it is called, and `folder:delete` takes it away along with its
   * descendants and every membership in them.
   *
   * **`trashContents` is the whole of the question `folder:delete` asks.**
   * `false` deletes the folder and leaves the assets in the library, no longer
   * filed anywhere; `true` sends every live asset in the subtree to the trash
   * in the same journal batch. It is never inferred — the window asks with a
   * checkbox and the CLI with a flag, because the two outcomes are not
   * degrees of the same thing.
   */
  | { readonly type: "folder:create"; readonly name: string; readonly parent: number | null }
  | { readonly type: "folder:rename"; readonly folder: number; readonly name: string }
  /**
   * Re-parents a folder. `null` is the top level, which is a real destination
   * rather than a missing one.
   *
   * The engine refuses a move into the folder's own subtree: it would cut that
   * subtree off from the root, leaving it undrawable in the pane and therefore
   * undeletable through it.
   */
  | { readonly type: "folder:move"; readonly folder: number; readonly parent: number | null }
  /** The pictures each of these folders' tiles draws (ADR-0043 §7). */
  | { readonly type: "folder:covers"; readonly folders: readonly number[] }
  /**
   * The folders a typed search finds by name (ADR-0057), so the grid can draw
   * them ahead of the assets. The engine reads the query, because the renderer
   * reads no RQL (`UI_SPEC.md` §4.1).
   */
  | { readonly type: "folder:find"; readonly query: string }
  | {
      readonly type: "folder:delete";
      readonly folder: number;
      readonly trashContents: boolean;
    }
  /**
   * What `folder:delete` with `trashContents` would trash and spare, for the
   * dialog that asks (ADR-0067 §3.3). Writes nothing.
   */
  | { readonly type: "folder:deletePreview"; readonly folder: number }
  /**
   * Copies a folder out as a directory inside `destination`, its subfolders
   * as directories in it (ADR-0080). Like `assets:export`, the one direction
   * that writes into a user's directory, and only one the user chose.
   * `export:progress` says how far it has got. Not on the remote allowlist.
   */
  | { readonly type: "folder:export"; readonly folder: number; readonly destination: string }
  /**
   * roost-props (temporary): writes the tags, source, note, timeline and
   * subtitle tracks of every file under a folder into a new directory inside
   * `destination`, for Catalogger's Import File Properties (ADR-0081). The
   * paths are Export folder…'s; `export:progress` says how far it has got. Not
   * on the remote allowlist. To be removed.
   */
  | {
      readonly type: "folder:exportProperties";
      readonly folder: number;
      readonly destination: string;
    }
  /**
   * Every tag and every tag group, for the page that arranges them
   * (ADR-0061). Groups are numbered here, because two may share a name.
   */
  | { readonly type: "tags:list" }
  /** Renames a tag, merging into one that has the new name already. */
  | { readonly type: "tag:rename"; readonly from: string; readonly to: string }
  /** Takes tags off every asset and out of the library (`tag_delete`). */
  | { readonly type: "tag:delete"; readonly tags: readonly string[] }
  /** A tag nothing carries yet, in a group or in none. */
  | { readonly type: "tag:create"; readonly name: string; readonly group: number | null }
  /** Puts tags in a group, or takes them out with `null`. */
  | { readonly type: "tag:group"; readonly tags: readonly string[]; readonly group: number | null }
  | { readonly type: "tagGroup:create"; readonly name: string }
  | { readonly type: "tagGroup:rename"; readonly group: number; readonly name: string }
  /** Deletes the group and leaves its tags, ungrouped. */
  | { readonly type: "tagGroup:delete"; readonly group: number }
  /**
   * Add a comment to one asset, at a moment or about the whole of it (ADR-0023).
   *
   * `atMs` is milliseconds into the medium; `null` is a comment about the
   * asset, which is what lets a `.zip` carry one. One asset rather than the
   * selection: a comment is a paragraph about one thing, for the reason
   * `UI_SPEC.md` §3.2 keeps the note off a multi-selection.
   *
   * The id is minted and journalled by the engine, so it is neither sent nor
   * answered with — the caller re-reads the asset, like every other edit.
   */
  | {
      readonly type: "comment:add";
      /** The asset the comment is about. Named apart from a comment's own id, exactly as the journal names them apart. */
      readonly asset: string;
      readonly atMs: number | null;
      readonly body: string;
    }
  /**
   * Edit a comment in place, keeping its identity and its place in the list.
   *
   * By its own id rather than by asset and index: an index would name a different
   * comment the moment another window added one, and the id is what the
   * journal already carries.
   */
  | {
      readonly type: "comment:set";
      readonly id: number;
      readonly atMs: number | null;
      readonly body: string;
    }
  | { readonly type: "comment:remove"; readonly id: number }
  /**
   * Hand an asset to the desktop's own handler.
   *
   * Answered by **main**: it needs `shell.openPath`, and the engine has no
   * desktop. `CONCEPT.md` §5 — a library holds anything, so a format Roost
   * cannot draw must not be a dead end.
   */
  | { readonly type: "asset:openExternally"; readonly id: string }
  /**
   * Hand a URL to the desktop's browser (ADR-0030 §5).
   *
   * Answered by **main**, which is where `shell` lives, and **refused unless
   * the scheme is `http:` or `https:`** — the renderer may not hand an
   * arbitrary scheme to the desktop's URL handler on a click, and `false` comes
   * back rather than an error, because a stored value that is not a link is an
   * ordinary state rather than a failure.
   *
   * This is not a network operation and does not touch invariant 7: nothing is
   * fetched here. The browser that opens is the user's, with their session and
   * their extensions, and Roost learns nothing about what it found.
   */
  | { readonly type: "link:open"; readonly url: string }
  /**
   * Show one asset in the desktop's file manager, selected.
   *
   * Answered by **main**, for the reason `asset:openExternally` gives, and with
   * the same rule: the renderer asks by id and learns only whether the
   * desktop did something. A path is what main acts on, never what the renderer
   * receives.
   */
  | { readonly type: "asset:reveal"; readonly id: string }
  /**
   * Put the selection's paths on the clipboard, one per line.
   *
   * Answered by **main**, which owns the clipboard. This is deliberately the
   * one way a path leaves the engine to somewhere a person can read it: the
   * user asked for it, it goes to them rather than to the renderer, and the
   * renderer learns only whether anything was copied.
   */
  | { readonly type: "asset:copyPath"; readonly ids: readonly string[] }
  /**
   * Puts the selection on the clipboard as **files**, for pasting into a file
   * manager or anything else that takes them (ADR-0034).
   *
   * Not the same thing as `asset:copyPath`, which puts the paths on as text —
   * that reaches a terminal and a text field, and a file manager ignores it.
   * Both are offered, because they answer different questions.
   */
  | { readonly type: "asset:copyFiles"; readonly ids: readonly string[] }
  /**
   * Puts one asset on the clipboard as a **picture**, for pasting into
   * something that takes an image rather than a file: a chat, an image editor,
   * a slide.
   *
   * One id, not a selection: a clipboard holds one picture. It is a separate
   * request from `asset:copyFiles` because the clipboard holds one format at a
   * time (ADR-0034 §3.4), so "the file" and "the picture" cannot be put on it
   * together.
   */
  | { readonly type: "asset:copyImage"; readonly id: string }
  /**
   * Drags the selection out of the window as files (ADR-0034 §4).
   *
   * Sent from `dragstart` after the window has cancelled its own drag, and
   * answered by **main**, which stages a named copy of each file and hands them
   * to the desktop as a native drag. The answer arrives when the drag **ends**,
   * dropped or abandoned, which is how the window knows it is no longer
   * carrying anything. Zero when nothing could be staged, in which case no drag
   * was started.
   */
  | { readonly type: "asset:dragOut"; readonly ids: readonly string[] }
  /**
   * What a named copy costs in this library: `free` where the filesystem can
   * clone a file, `copies` where every byte is written again.
   *
   * Asked once per library, because the window has to decide **inside**
   * `dragstart`, synchronously, whether a drag goes out as files or stays
   * inside the window, and on a filesystem that copies, a large selection
   * would keep the hand waiting before anything moved (ADR-0034 §4).
   */
  | { readonly type: "handoff:cost" }
  /**
   * Move the selection to the trash, or bring it back out (ADR-0022).
   *
   * Reversible, and the only thing `Delete` does. Nothing on disk moves and no
   * metadata is lost — a trashed asset keeps its tags, rating, note, and folder
   * memberships, and simply stops matching every query but `is:trashed`.
   */
  | { readonly type: "assets:trash"; readonly ids: readonly string[] }
  | { readonly type: "assets:restore"; readonly ids: readonly string[] }
  /**
   * Remove the selection from the library, permanently.
   *
   * What "Delete permanently" sends. Not reversible: the row, everything
   * hanging off it, and its file under `files/` are all gone
   * (ADR-0031). A referenced original is never touched.
   */
  | { readonly type: "assets:remove"; readonly ids: readonly string[] }
  /**
   * Remove everything the trash holds, and answer with what went.
   *
   * The count comes back because the renderer cannot compute it: emptying is
   * over what the *engine* sees in the trash, not over a selection, and the
   * status bar has to be able to say what happened.
   */
  | { readonly type: "assets:emptyTrash" }
  /**
   * What "Reclaim space" would delete: objects nothing references (ADR-0031).
   *
   * A whole-store walk, so it is asked for by a menu item and never on a
   * schedule. Separate from the reclaim itself because the numbers are what the
   * confirmation is *about* — nobody should approve a deletion whose size they
   * have not been shown.
   */
  | { readonly type: "library:reclaimable" }
  /**
   * Delete the objects nothing references, and answer with what went.
   *
   * Checks again rather than acting on the numbers the dialog was shown: those
   * are a screenful old by the time anyone clicks, and this deletes files.
   * Refuses — as `roost doctor --reclaim` does — when the index and the object
   * store disagree, because an orphan is only an orphan relative to the index.
   */
  | { readonly type: "library:reclaim" }
  /**
   * Copy the selection's originals into a directory the user chose.
   *
   * The one place Roost writes into a user's directory, and it does so only
   * because the user picked the directory in a dialog and asked for it by name.
   * Nothing under `files/` is moved, modified, or removed — an export is a
   * copy out (RL-16 is about the reverse direction).
   */
  | {
      readonly type: "assets:export";
      readonly ids: readonly string[];
      readonly destination: string;
    }
  /**
   * Move or copy the selection into another library (ADR-0054).
   *
   * `target` is a library's root, as the recent list names it. The engine
   * opens it for the length of the transfer and shows it nowhere, so this is
   * not a second open library (ADR-0020). `take` says what happens to the
   * source's assets once the target holds them; the file is copied either way.
   */
  | {
      readonly type: "assets:transfer";
      readonly ids: readonly string[];
      readonly target: string;
      readonly take: Take;
      /** The target's password, when it has one (ADR-0071 §3.2). */
      readonly password?: string;
    }
  /**
   * Stop the transfer that is running (ADR-0054 §3.9).
   *
   * Answers whether there was one. The transfer itself answers its own request
   * a moment later, with `cancelled` set and what had arrived by then.
   */
  | { readonly type: "assets:transferCancel" }
  /**
   * Stop the import that is running, of paths or of an Eagle library
   * (ADR-0055 §3.3).
   *
   * Answers whether there was one. The import answers its own request a moment
   * later, with `cancelled` set and what had arrived by then.
   */
  | { readonly type: "import:cancel" }
  /**
   * Import files and directories into the open library.
   *
   * Paths, not bytes: the renderer gets a path for a dropped file from the
   * preload and never reads one. Directories are walked by the engine, which
   * is the side with a filesystem.
   *
   * Originals are never moved, modified, or deleted (RL-10), and in
   * `referenced` mode nothing is written into the user's directories at all
   * (RL-16).
   */
  | {
      readonly type: "import:paths";
      readonly paths: readonly string[];
      readonly take: Take;
      /** Applied to everything imported in this run. */
      readonly tags: readonly string[];
      /**
       * The folder every newly imported asset joins, or `null` for none
       * (ADR-0037).
       *
       * The window sends the folder it is showing, so an import lands where
       * the person who started it was looking. `null` where no folder is open
       * — the library's root is a destination, not a missing answer.
       *
       * Duplicates do not join it; `import:fileDuplicates` is how they can.
       */
      readonly folder: number | null;
    }
  /**
   * Put the last import's duplicates into a folder (ADR-0037 §3).
   *
   * The answer to the pop-up a finished import raises: these files were already
   * here, and *this* is where they should also be. It is an **add** — an asset
   * belongs to as many folders as it was put in — so nothing is taken out of
   * anywhere, and the dialog's other choice writes nothing at all.
   *
   * The ids are not sent. The engine kept the list from the run that
   * reported them, because a large re-import produces more of them than a
   * window should be handed and then handed back.
   *
   * `null` files each one in the folder its own directory became, made where
   * the run did not need to make it (ADR-0058 §3.4) — the offer a report with
   * `duplicatesPlaced` makes.
   */
  | { readonly type: "import:fileDuplicates"; readonly folder: number | null }
  /**
   * Imports one file a phone sent, from where main staged it (ADR-0073 §3.5).
   *
   * Asked by **main** only, and refused from a window as `library:checkPassword`
   * is. It is not the window's import: no progress, nothing `import:cancel`
   * stops, and no duplicates kept for `import:fileDuplicates`, so a phone's file
   * raises nothing on a desktop nobody is watching. The file is moved, never
   * copied: it is main's own, inside the library's `staging/`.
   */
  | { readonly type: "import:received"; readonly path: string; readonly folder: number | null }
  /**
   * What an Eagle library holds, without importing any of it (ADR-0032 §6).
   *
   * Writes nothing, and needs no library open: reading what is in an Eagle
   * library is a question that stands on its own, and answering it should not
   * require having somewhere to put the answer yet.
   *
   * It is **not** a filter. Nothing is selected from the result — the import
   * brings everything — so this exists to answer "what am I about to do",
   * including the parts that cannot be carried across.
   */
  | { readonly type: "eagle:survey"; readonly path: string }
  /**
   * Import an Eagle library, translating its metadata (ADR-0032).
   *
   * The bytes are **copied** by default: moving them would empty the Eagle
   * library the person may still want, and `take` is what says otherwise
   * (RL-26). Eagle's own library is only ever read.
   */
  | { readonly type: "eagle:import"; readonly path: string; readonly take: Take }
  /**
   * What the derive queue is holding, and what this machine can draw.
   *
   * Asked when the window opens a library and after a run finishes, so an
   * empty cell can say why it is empty rather than looking broken.
   */
  | { readonly type: "derive:status" }
  /**
   * Offer parked work again, now that a missing tool may exist.
   *
   * `reason` names which parked work to release — `missing:ffmpeg` after
   * installing it — or `null` for all of it. Releasing everything would also
   * retry formats this build genuinely cannot draw, which costs a full pass to
   * reach the same answer.
   */
  | { readonly type: "derive:retry"; readonly reason: string | null }
  /**
   * *Try again* for one file (ADR-0050): its parked or failed job goes back in
   * the queue and is derived next. `false` when it had none.
   */
  | { readonly type: "derive:retryAsset"; readonly id: string }
  /**
   * The cells this window has on screen right now, at rest, for the queue to
   * draw the ones still waiting, in place of the last list (ADR-0065).
   *
   * **The window says so**, because a missed `roost://thumb` cannot tell a cell
   * on screen from one above or below it, and a short list made from misses
   * forgot what was being looked at (ADR-0049 §5).
   */
  | { readonly type: "derive:onScreen"; readonly ids: readonly string[] }
  /**
   * Install a backend this machine is missing, from its own package manager
   * (ADR-0042).
   *
   * `backend` is a closed vocabulary of two, and that is the whole of what the
   * window may say: the command and its arguments are constants in
   * `@roost/media`, so there is no field here in which a program could travel.
   * Asked only where `WireCapability.installable` said a button could be drawn;
   * the engine refuses on every other platform rather than trusting that.
   */
  | { readonly type: "capability:install"; readonly backend: InstallableBackend }
  /**
   * What has no picture, and why (`UI_SPEC.md` §3.13).
   *
   * `state` picks which half: `failed` is work that went wrong and can be tried
   * again, `blocked` is work this machine cannot do as it stands. The status bar
   * draws one line for each and both open the same list.
   *
   * Asked only when somebody opens it: the status bar needs a count, and this
   * reads every stalled row to group them. A window that asked for it beside
   * `derive:status` would pay for a list nobody had looked at.
   */
  | { readonly type: "derive:failures"; readonly state: "failed" | "blocked" }
  /**
   * Puts a block of text on the clipboard. Answered by main.
   *
   * The renderer has no clipboard of its own (invariant 11), and this is the
   * one thing it needs to put there that is not an asset: a list of what failed,
   * for a bug report or a shell loop.
   */
  | { readonly type: "clipboard:copyText"; readonly text: string }
  /**
   * Ask the user for something to import. Answered by main.
   *
   * `what` picks the dialog rather than filtering one: `files` opens a file
   * chooser, `folders` a directory chooser. It used to be one dialog with both
   * properties set, which every desktop resolves by drawing the file chooser
   * and letting a directory be picked in it — so "import that folder" meant
   * navigating to the folder's parent, which is the one place its contents are
   * not shown.
   */
  | { readonly type: "dialog:chooseImport"; readonly what: ImportSubject }
  /**
   * The chooser for **Add subtitle…** (ADR-0025).
   *
   * Not `dialog:chooseImport` with `what: "files"`: that one says "Import" on
   * its button and takes anything. Attaching a caption track is narrower — it
   * is filtered to the extensions a subtitle has, and it opens in Downloads
   * rather than Pictures, because that is where one arrives.
   */
  | { readonly type: "dialog:chooseSubtitle" }
  /**
   * Ask the user for an Eagle library directory (ADR-0032).
   *
   * Its own chooser rather than `dialog:chooseImport` with `what: "folders"`,
   * for the reason {@link dialog:chooseSubtitle} has one: that dialog says
   * "Import" on its button and takes several directories, and this takes
   * exactly one and does something different with it.
   */
  | { readonly type: "dialog:chooseEagle" }
  /**
   * Ask the user for an existing library directory.
   *
   * Answered by **main**, not the engine: a dialog belongs to a window, and the
   * engine has none. It is a request like any other so that the renderer has
   * exactly one way to ask for anything.
   */
  | { readonly type: "dialog:openLibrary" }
  /** Ask the user where a new library should go. Answered by main. */
  | { readonly type: "dialog:chooseLocation" };

export type RequestType = Request["type"];

/** The member of {@link Request} named by `T`. */
export type RequestOf<T extends RequestType> = Extract<Request, { type: T }>;

/**
 * The response to each request.
 *
 * `null` where there is nothing to say: an explicit null round-trips through
 * `structuredClone` and through a validator, and `undefined` does not survive
 * every path it would have to take.
 */
export interface Responses {
  "library:open": LibrarySummary;
  "library:create": LibrarySummary;
  "library:current": LibrarySummary | null;
  "recent:list": readonly WireRecentLibrary[];
  /** The new list, so one round trip answers "and now?". */
  "recent:forget": readonly WireRecentLibrary[];
  "recent:pin": readonly WireRecentLibrary[];
  "library:close": null;
  "library:rename": LibrarySummary;
  "library:setPassword": LibrarySummary;
  "library:checkPassword": boolean;
  "remote:status": WireRemoteStatus;
  "remote:share": WireRemoteStatus;
  "remote:revoke": WireRemoteStatus;
  "remote:find": WireRemoteFound;
  "app:quit": null;
  "app:about": WireAbout;
  "library:stats": LibraryStats;
  "library:sidebar": WireSidebar;
  "assets:page": AssetPage;
  "assets:count": number;
  "assets:whereabouts": readonly WireWhereabouts[];
  "query:check": QueryCheck;
  "query:split": WireSplitQuery;
  /** The composed query text, which the window puts in the search field. */
  "query:join": string;
  /** The rewritten query text, or the one that came in when it named no folder. */
  "query:subfolders": string;
  /** `null` when there is nothing to narrow: the menus keep the library's lists. */
  "facets:vocabulary": WireFacetVocabulary | null;
  "settings:read": WireSettings;
  "settings:write": WireSettings;
  "asset:detail": WireAssetDetail | null;
  "asset:summary": WireSelectionSummary;
  /**
   * Every edit answers with `null` and the inspector re-reads.
   *
   * `UI_SPEC.md` asks each edit to read the record back rather than trust what
   * it sent, and an edit that returned its own idea of the new state would be
   * exactly the trust it is avoiding — the engine normalises names, drops an
   * all-whitespace note, and deduplicates tags.
   */
  "asset:rate": null;
  "asset:note": null;
  "asset:source": null;
  "asset:poster": null;
  "asset:thumbnail": WireThumbnailChosen;
  "asset:thumbnailSet": number;
  "asset:thumbnailClear": number;
  "asset:thumbnailRefresh": number;
  "asset:rename": null;
  "asset:create": WireCreated;
  "asset:readText": WireText;
  "asset:saveText": WireTextSaved;
  /** How many caption tracks were attached (ADR-0025). */
  "asset:addSubtitle": WireSubtitlesAdded;
  "asset:subtitleDelete": null;
  "clipboard:paste": WirePasted;
  "asset:tagAdd": null;
  "asset:tagRemove": null;
  "asset:folderAdd": null;
  "asset:folderRemove": null;
  "assets:deleteInFolder": WireLeftFolder;
  "assets:deleteInFolderPreview": WireLeftFolder;
  /** The new folder's id, so the window can go straight to it. */
  "folder:create": number;
  "folder:rename": null;
  "folder:move": null;
  "folder:covers": readonly WireFolderCover[];
  /**
   * Folder ids, or `null` when the query is not one a folder can answer: words
   * and at most one folder, nothing else.
   */
  "folder:find": readonly number[] | null;
  "folder:delete": WireFolderDeleted;
  "folder:deletePreview": WireFolderDeleted;
  "folder:export": WireFolderExportReport;
  "folder:exportProperties": WireFolderPropertiesReport; // roost-props (temporary): ADR-0081.
  "tags:list": WireTagList;
  "tag:rename": null;
  "tag:delete": null;
  "tag:create": null;
  "tag:group": null;
  /** The new group's id, so the page can go straight to it. */
  "tagGroup:create": number;
  "tagGroup:rename": null;
  "tagGroup:delete": null;
  "comment:add": null;
  "comment:set": null;
  "comment:remove": null;
  /** `false` when the desktop had no handler for it. */
  "asset:openExternally": boolean;
  /** `false` when the scheme is not `http(s)`, or the desktop refused it. */
  "link:open": boolean;
  /** `false` when the bytes are not on this machine. */
  "asset:reveal": boolean;
  /** `false` when nothing could be located, so nothing was put on the clipboard. */
  "asset:copyPath": boolean;
  /** How many files reached the clipboard; zero when none could be staged. */
  "asset:copyFiles": number;
  /** `false` when no picture could be made of it, so the clipboard is as it was. */
  "asset:copyImage": boolean;
  /** How many files the drag carried; zero when none could be staged. */
  "asset:dragOut": number;
  "handoff:cost": HandoffCost;
  "assets:trash": null;
  "assets:restore": null;
  "assets:remove": WireRemoval;
  "assets:emptyTrash": WireRemoval;
  "library:reclaimable": WireReclaimable;
  /** What was actually deleted; `blocked` is always `null` here. */
  "library:reclaim": WireReclaimable;
  "assets:export": WireExportReport;
  "assets:transfer": WireTransferReport;
  "assets:transferCancel": boolean;
  "import:cancel": boolean;
  "import:paths": WireImportReport;
  "import:fileDuplicates": WireFiled;
  "import:received": WireReceived;
  "eagle:survey": WireEagleSurvey;
  "eagle:import": WireEagleReport;
  "derive:status": WireDeriveStatus;
  /** The status after the retry, so one round trip answers "and now?". */
  "derive:retry": WireDeriveStatus;
  "derive:retryAsset": boolean;
  "derive:onScreen": null;
  "capability:install": WireInstallOutcome;
  "derive:failures": WireDeriveFailures;
  /** `false` when there was nothing to copy. */
  "clipboard:copyText": boolean;
  /** `null` when the user cancelled; an empty array is not a thing a dialog returns. */
  "dialog:chooseImport": readonly string[] | null;
  /** The chosen subtitles, or `null` if the dialog was cancelled. */
  "dialog:chooseSubtitle": readonly string[] | null;
  /** One Eagle library directory, or `null` if the dialog was cancelled. */
  "dialog:chooseEagle": string | null;
  /** `null` when the user cancelled, which is an outcome rather than a failure. */
  "dialog:openLibrary": string | null;
  "dialog:chooseLocation": string | null;
}

export type ResponseOf<T extends RequestType> = Responses[T];

/** A validator per member. A member without one does not compile. */
export const REQUEST_VALIDATORS: {
  readonly [T in RequestType]: (source: Record<string, unknown>) => Checked<RequestOf<T>>;
} = {
  "library:open": (source) => {
    const path = readNonEmpty(source, "path");
    if (!path.ok) return path;
    const password = readOptionalString(source, "password");
    if (!password.ok) return password;
    return ok({
      type: "library:open",
      path: path.value,
      ...(password.value === undefined ? {} : { password: password.value }),
    });
  },

  "library:create": (source) => {
    const parent = readNonEmpty(source, "parent");
    if (!parent.ok) return parent;
    // Non-empty is all this end knows: a library has to be called something.
    // What a filesystem will actually accept is the engine's question, and it
    // asks it before turning the name into a path.
    const name = readNonEmpty(source, "name");
    if (!name.ok) return name;
    return ok({ type: "library:create", parent: parent.value, name: name.value });
  },

  "library:current": () => ok({ type: "library:current" }),

  "recent:list": () => ok({ type: "recent:list" }),

  "recent:forget": (source) => {
    const root = readNonEmpty(source, "root");
    if (!root.ok) return root;
    return ok({ type: "recent:forget", root: root.value });
  },

  "recent:pin": (source) => {
    const root = readNonEmpty(source, "root");
    if (!root.ok) return root;
    const pinned = readBoolean(source, "pinned");
    if (!pinned.ok) return pinned;
    return ok({ type: "recent:pin", root: root.value, pinned: pinned.value });
  },
  "library:close": () => ok({ type: "library:close" }),

  "library:rename": (source) => {
    // Non-empty, as for `library:create`: what a filesystem accepts is the
    // engine's question.
    const name = readNonEmpty(source, "name");
    if (!name.ok) return name;
    return ok({ type: "library:rename", name: name.value });
  },

  "library:setPassword": (source) => {
    const current = readOptionalString(source, "current");
    if (!current.ok) return current;
    // Non-empty when it is set: an empty password is not one, and the engine
    // says so too, but a window that sent one has a bug worth hearing about.
    const next = readNullable(source, "next", readNonEmpty);
    if (!next.ok) return next;
    return ok({
      type: "library:setPassword",
      next: next.value,
      ...(current.value === undefined ? {} : { current: current.value }),
    });
  },
  "library:checkPassword": (source) => {
    const password = readString(source, "password");
    if (!password.ok) return password;
    return ok({ type: "library:checkPassword", password: password.value });
  },

  "remote:status": () => ok({ type: "remote:status" }),

  "remote:share": (source) => {
    const on = readBoolean(source, "on");
    if (!on.ok) return on;
    return ok({ type: "remote:share", on: on.value });
  },

  "remote:revoke": (source) => {
    const device = readNonEmpty(source, "device");
    if (!device.ok) return device;
    return ok({ type: "remote:revoke", device: device.value });
  },

  "remote:find": (source) => {
    const address = readNonEmpty(source, "address");
    if (!address.ok) return address;
    return ok({ type: "remote:find", address: address.value });
  },

  "app:quit": () => ok({ type: "app:quit" }),
  "app:about": () => ok({ type: "app:about" }),
  "library:stats": () => ok({ type: "library:stats" }),
  "library:sidebar": () => ok({ type: "library:sidebar" }),

  "assets:page": (source) => {
    // An empty query is legal and means the whole library, so this is
    // `readString` rather than `readNonEmpty`.
    const query = readString(source, "query");
    if (!query.ok) return query;

    const limit = readInteger(source, "limit");
    if (!limit.ok) return limit;
    // A limit is bounded at both ends here rather than clamped, because a
    // renderer asking for a million rows is a bug and answering it politely
    // would hide the bug behind a slow window.
    if (limit.value < 1 || limit.value > MAX_PAGE_LIMIT) {
      return bad(`limit: expected 1 to ${MAX_PAGE_LIMIT}`);
    }

    const after = readCursor(source["after"]);
    if (!after.ok) return within("after", after);

    const sort = readSort(source["sort"]);
    if (!sort.ok) return within("sort", sort);

    return ok({
      type: "assets:page",
      query: query.value,
      limit: limit.value,
      after: after.value,
      sort: sort.value,
    });
  },
  "assets:count": (source) => {
    const query = readString(source, "query");
    return query.ok ? ok({ type: "assets:count", query: query.value }) : query;
  },
  "assets:whereabouts": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    // A page's worth. The window asks for the cards it holds, and a longer
    // list is a message nothing here wrote.
    if (ids.value.length > MAX_PAGE_LIMIT) return bad(`ids: at most ${MAX_PAGE_LIMIT}`);
    return ok({ type: "assets:whereabouts", ids: ids.value });
  },

  "query:check": (source) => {
    const query = readString(source, "query");
    return query.ok ? ok({ type: "query:check", query: query.value }) : query;
  },

  "query:split": (source) => {
    const query = readString(source, "query");
    return query.ok ? ok({ type: "query:split", query: query.value }) : query;
  },

  "query:join": (source) => {
    // An empty place is the whole library, so `readString` rather than
    // `readNonEmpty` — filtering everything is the ordinary case.
    const place = readString(source, "place");
    if (!place.ok) return place;
    const facets = readFacets(source["facets"]);
    return facets.ok
      ? ok({ type: "query:join", place: place.value, facets: facets.value })
      : facets;
  },

  "query:subfolders": (source) => {
    const query = readString(source, "query");
    if (!query.ok) return query;
    const on = readBoolean(source, "on");
    return on.ok ? ok({ type: "query:subfolders", query: query.value, on: on.value }) : on;
  },

  "facets:vocabulary": (source) => {
    // Empty is the whole library, which is a place and not a fault.
    const place = readString(source, "place");
    if (!place.ok) return place;
    const facets = readFacets(source["facets"]);
    return facets.ok
      ? ok({ type: "facets:vocabulary", place: place.value, facets: facets.value })
      : facets;
  },

  "settings:read": () => ok({ type: "settings:read" }),

  "settings:write": (source) => {
    // Every field is optional and absent means "leave it alone", so a build
    // that learns another setting does not have to send the first one back.
    // A key that is present is still validated: "absent" and "not a boolean"
    // are different answers, and only the first of them is a request.
    const patch: {
      place?: ViewPlace;
      showSubfolderContents?: boolean;
      fitVideoToWindow?: boolean;
      mediaVolume?: number;
      mediaMuted?: boolean;
      sortKey?: SortKey;
      sortDescending?: boolean;
      gridView?: string;
      matchImageProportions?: boolean;
      gridZooms?: Readonly<Record<string, number>>;
      showFolders?: boolean;
      showSidebar?: boolean;
      showInspector?: boolean;
      sidebarWidth?: number;
      inspectorWidth?: number;
      handOutByName?: boolean;
    } = {};

    for (const key of [
      "showSubfolderContents",
      "fitVideoToWindow",
      "mediaMuted",
      "sortDescending",
      "matchImageProportions",
      "showFolders",
      "showSidebar",
      "showInspector",
      "handOutByName",
    ] as const) {
      if (source[key] === undefined) continue;
      const on = readBoolean(source, key);
      if (!on.ok) return on;
      patch[key] = on.value;
    }

    if (source["place"] !== undefined) {
      const place = readOneOf(source, "place", VIEW_PLACES);
      if (!place.ok) return place;
      patch.place = place.value as ViewPlace;
    }

    if (source["sortKey"] !== undefined) {
      const key = readOneOf(source, "sortKey", SORT_KEYS);
      if (!key.ok) return key;
      patch.sortKey = key.value as SortKey;
    }

    // The view is a string rather than one of `GRID_VIEWS` on purpose: the
    // vocabulary is the window's, and an engine refusing a view it has not
    // heard of would refuse the next build's (`WireSettings`).
    if (source["gridView"] !== undefined) {
      const view = readNonEmpty(source, "gridView");
      if (!view.ok) return view;
      patch.gridView = view.value;
    }

    // Keyed by the view's name, which is the window's vocabulary and not
    // checked here for the reason `gridView` is not.
    if (source["gridZooms"] !== undefined) {
      const zooms = source["gridZooms"];
      if (!isRecord(zooms)) return bad("gridZooms: expected an object");
      const checked: Record<string, number> = {};
      for (const [view, zoom] of Object.entries(zooms)) {
        if (typeof zoom !== "number" || !Number.isSafeInteger(zoom) || zoom <= 0) {
          return bad(`gridZooms.${view}: expected a positive integer`);
        }
        checked[view] = zoom;
      }
      patch.gridZooms = checked;
    }

    for (const key of ["sidebarWidth", "inspectorWidth"] as const) {
      if (source[key] === undefined) continue;
      const value = readInteger(source, key);
      if (!value.ok) return value;
      if (value.value < 0) return bad(`${key}: expected zero or more`);
      patch[key] = value.value;
    }

    // Percent, and bounded on both sides: the element takes 0–1 and throws on
    // anything outside it, so a window sending 400 would be a window that
    // cannot play the next video it opens.
    if (source["mediaVolume"] !== undefined) {
      const value = readInteger(source, "mediaVolume");
      if (!value.ok) return value;
      if (value.value < 0 || value.value > 100) return bad("mediaVolume: expected 0 to 100");
      patch.mediaVolume = value.value;
    }

    return ok({ type: "settings:write", ...patch });
  },

  "asset:detail": (source) => {
    const id = readAssetId(source, "id");
    return id.ok ? ok({ type: "asset:detail", id: id.value }) : id;
  },

  "asset:summary": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    return ok({ type: "asset:summary", ids: ids.value });
  },

  "asset:rate": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    const rating = readNullable(source, "rating", readInteger);
    if (!rating.ok) return rating;
    // The range is checked by the engine, which owns `MAX_RATING`. What is
    // checked here is that it is an integer or an explicit null — the shape,
    // not the rule.
    return ok({ type: "asset:rate", ids: ids.value, rating: rating.value });
  },

  "asset:note": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    const note = readNullable(source, "note", readString);
    if (!note.ok) return note;
    return ok({ type: "asset:note", ids: ids.value, note: note.value });
  },

  "asset:source": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    // No shape beyond "a string or an explicit null": what counts as a source
    // is the user's to decide (ADR-0030 §2), and the scheme is read where the
    // value is *opened*, not where it is stored.
    const url = readNullable(source, "url", readString);
    if (!url.ok) return url;
    return ok({ type: "asset:source", ids: ids.value, url: url.value });
  },

  "link:open": (source) => {
    const url = readNonEmpty(source, "url");
    return url.ok ? ok({ type: "link:open", url: url.value }) : url;
  },

  "asset:poster": (source) => {
    const id = readAssetId(source, "id");
    if (!id.ok) return id;
    const atMs = readMoment(source);
    if (!atMs.ok) return atMs;
    return ok({ type: "asset:poster", id: id.value, atMs: atMs.value });
  },

  "asset:thumbnail": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    if (ids.value.length === 0) return bad("ids: expected at least one");
    const from = readOneOf(source, "from", THUMBNAIL_SOURCES);
    if (!from.ok) return from;
    return ok({ type: "asset:thumbnail", ids: ids.value, from: from.value });
  },

  "asset:thumbnailSet": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    if (ids.value.length === 0) return bad("ids: expected at least one");
    const path = readNonEmpty(source, "path");
    if (!path.ok) return path;
    return ok({ type: "asset:thumbnailSet", ids: ids.value, path: path.value });
  },

  "asset:thumbnailClear": (source) => {
    const ids = readAssetIdArray(source, "ids");
    return ids.ok ? ok({ type: "asset:thumbnailClear", ids: ids.value }) : ids;
  },

  "asset:thumbnailRefresh": (source) => {
    const ids = readAssetIdArray(source, "ids");
    return ids.ok ? ok({ type: "asset:thumbnailRefresh", ids: ids.value }) : ids;
  },

  "asset:create": (source) => {
    const name = readNonEmpty(source, "name");
    if (!name.ok) return name;
    // `readString`, not `readNonEmpty`: an empty file is the ordinary case
    // here, since the dialog asks for a name and nothing else.
    const text = readString(source, "text");
    if (!text.ok) return text;
    const folder = readNullable(source, "folder", readFolderIn);
    if (!folder.ok) return folder;
    return ok({ type: "asset:create", name: name.value, text: text.value, folder: folder.value });
  },

  "clipboard:paste": (source) => {
    const take = readOneOf(source, "take", TAKES);
    if (!take.ok) return take;
    const folder = readNullable(source, "folder", readFolderIn);
    if (!folder.ok) return folder;
    return ok({ type: "clipboard:paste", take: take.value, folder: folder.value });
  },

  "asset:readText": (source) => {
    const id = readAssetId(source, "id");
    return id.ok ? ok({ type: "asset:readText", id: id.value }) : id;
  },

  "asset:saveText": (source) => {
    const id = readAssetId(source, "id");
    if (!id.ok) return id;
    const text = readString(source, "text");
    if (!text.ok) return text;
    const size = readInteger(source, "size");
    if (!size.ok) return size;
    // A modification time in milliseconds carries a fraction, so it is a
    // finite number rather than an integer.
    const mtimeMs = source["mtimeMs"];
    if (typeof mtimeMs !== "number" || !Number.isFinite(mtimeMs)) {
      return bad("mtimeMs: expected a finite number");
    }
    const bom = readBoolean(source, "bom");
    if (!bom.ok) return bom;
    const crlf = readBoolean(source, "crlf");
    if (!crlf.ok) return crlf;
    const force = readBoolean(source, "force");
    if (!force.ok) return force;
    return ok({
      type: "asset:saveText",
      id: id.value,
      text: text.value,
      size: size.value,
      mtimeMs,
      bom: bom.value,
      crlf: crlf.value,
      force: force.value,
    });
  },

  "asset:addSubtitle": (source) => {
    const id = readAssetId(source, "id");
    if (!id.ok) return id;
    const paths = readStringArray(source, "paths");
    if (!paths.ok) return paths;
    if (paths.value.length === 0) return bad("paths: expected at least one");
    if (paths.value.some((path) => path.trim() === "")) {
      return bad("paths: expected non-empty strings");
    }
    return ok({ type: "asset:addSubtitle", id: id.value, paths: paths.value });
  },

  "asset:subtitleDelete": (source) => {
    const id = readAssetId(source, "id");
    if (!id.ok) return id;
    const track = readAssetId(source, "track");
    if (!track.ok) return track;
    return ok({ type: "asset:subtitleDelete", id: id.value, track: track.value });
  },

  "asset:rename": (source) => {
    const id = readAssetId(source, "id");
    if (!id.ok) return id;
    const name = readNonEmpty(source, "name");
    if (!name.ok) return name;
    return ok({ type: "asset:rename", id: id.value, name: name.value });
  },

  "asset:tagAdd": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    const tags = readStringArray(source, "tags");
    if (!tags.ok) return tags;
    return ok({ type: "asset:tagAdd", ids: ids.value, tags: tags.value });
  },

  "asset:tagRemove": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    const tags = readStringArray(source, "tags");
    if (!tags.ok) return tags;
    return ok({ type: "asset:tagRemove", ids: ids.value, tags: tags.value });
  },

  "asset:folderAdd": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    const folder = readFolder(source);
    if (!folder.ok) return folder;
    return ok({ type: "asset:folderAdd", ids: ids.value, folder: folder.value });
  },

  "asset:folderRemove": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    const folder = readFolder(source);
    if (!folder.ok) return folder;
    return ok({ type: "asset:folderRemove", ids: ids.value, folder: folder.value });
  },

  "assets:deleteInFolder": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    const folder = readFolder(source);
    if (!folder.ok) return folder;
    const subtree = readBoolean(source, "subtree");
    if (!subtree.ok) return subtree;
    return ok({
      type: "assets:deleteInFolder",
      ids: ids.value,
      folder: folder.value,
      subtree: subtree.value,
    });
  },

  "assets:deleteInFolderPreview": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    const folder = readFolder(source);
    if (!folder.ok) return folder;
    const subtree = readBoolean(source, "subtree");
    if (!subtree.ok) return subtree;
    return ok({
      type: "assets:deleteInFolderPreview",
      ids: ids.value,
      folder: folder.value,
      subtree: subtree.value,
    });
  },

  "folder:create": (source) => {
    const name = readNonEmpty(source, "name");
    if (!name.ok) return name;
    // `null` is the top level, which is a real answer rather than a missing
    // one: there is no root row for a folder to be created under.
    const parent = readNullable(source, "parent", readFolderIn);
    if (!parent.ok) return parent;
    return ok({ type: "folder:create", name: name.value, parent: parent.value });
  },

  "folder:rename": (source) => {
    const folder = readFolder(source);
    if (!folder.ok) return folder;
    const name = readNonEmpty(source, "name");
    if (!name.ok) return name;
    return ok({ type: "folder:rename", folder: folder.value, name: name.value });
  },

  "folder:move": (source) => {
    const folder = readFolder(source);
    if (!folder.ok) return folder;
    const parent = readNullable(source, "parent", readFolderIn);
    if (!parent.ok) return parent;
    return ok({ type: "folder:move", folder: folder.value, parent: parent.value });
  },

  "folder:covers": (source) => {
    const list = source["folders"];
    if (!Array.isArray(list)) return bad("folders: expected an array");
    // Bounded: the window asks for the children on screen, and a list this
    // long is a message nothing here wrote.
    if (list.length > 10_000) return bad("folders: too many");
    const folders: number[] = [];
    for (const value of list) {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
        return bad("folders: expected folder ids");
      }
      folders.push(value);
    }
    return ok({ type: "folder:covers", folders });
  },

  "folder:find": (source) => {
    const query = readString(source, "query");
    return query.ok ? ok({ type: "folder:find", query: query.value }) : query;
  },

  "folder:delete": (source) => {
    const folder = readFolder(source);
    if (!folder.ok) return folder;
    const trashContents = readBoolean(source, "trashContents");
    if (!trashContents.ok) return trashContents;
    return ok({
      type: "folder:delete",
      folder: folder.value,
      trashContents: trashContents.value,
    });
  },

  "folder:deletePreview": (source) => {
    const folder = readFolder(source);
    return folder.ok ? ok({ type: "folder:deletePreview", folder: folder.value }) : folder;
  },

  "folder:export": (source) => {
    const folder = readFolder(source);
    if (!folder.ok) return folder;
    const destination = readNonEmpty(source, "destination");
    if (!destination.ok) return destination;
    return ok({ type: "folder:export", folder: folder.value, destination: destination.value });
  },

  // roost-props (temporary): Export file properties… (ADR-0081).
  "folder:exportProperties": (source) => {
    const folder = readFolder(source);
    if (!folder.ok) return folder;
    const destination = readNonEmpty(source, "destination");
    if (!destination.ok) return destination;
    return ok({
      type: "folder:exportProperties",
      folder: folder.value,
      destination: destination.value,
    });
  },

  "tags:list": () => ok({ type: "tags:list" }),

  "tag:rename": (source) => {
    const from = readNonEmpty(source, "from");
    if (!from.ok) return from;
    const to = readNonEmpty(source, "to");
    return to.ok ? ok({ type: "tag:rename", from: from.value, to: to.value }) : to;
  },

  "tag:delete": (source) => {
    const tags = readStringArray(source, "tags");
    return tags.ok ? ok({ type: "tag:delete", tags: tags.value }) : tags;
  },

  "tag:create": (source) => {
    const name = readNonEmpty(source, "name");
    if (!name.ok) return name;
    const group = readNullable(source, "group", readGroupIn);
    return group.ok ? ok({ type: "tag:create", name: name.value, group: group.value }) : group;
  },

  "tag:group": (source) => {
    const tags = readStringArray(source, "tags");
    if (!tags.ok) return tags;
    const group = readNullable(source, "group", readGroupIn);
    return group.ok ? ok({ type: "tag:group", tags: tags.value, group: group.value }) : group;
  },

  "tagGroup:create": (source) => {
    const name = readNonEmpty(source, "name");
    return name.ok ? ok({ type: "tagGroup:create", name: name.value }) : name;
  },

  "tagGroup:rename": (source) => {
    const group = readGroupIn(source, "group");
    if (!group.ok) return group;
    const name = readNonEmpty(source, "name");
    return name.ok ? ok({ type: "tagGroup:rename", group: group.value, name: name.value }) : name;
  },

  "tagGroup:delete": (source) => {
    const group = readGroupIn(source, "group");
    return group.ok ? ok({ type: "tagGroup:delete", group: group.value }) : group;
  },

  "comment:add": (source) => {
    const asset = readAssetId(source, "asset");
    if (!asset.ok) return asset;
    const atMs = readMoment(source);
    if (!atMs.ok) return atMs;
    const body = readNonEmpty(source, "body");
    if (!body.ok) return body;
    return ok({ type: "comment:add", asset: asset.value, atMs: atMs.value, body: body.value });
  },

  "comment:set": (source) => {
    const id = readInteger(source, "id");
    if (!id.ok) return id;
    const atMs = readMoment(source);
    if (!atMs.ok) return atMs;
    const body = readNonEmpty(source, "body");
    if (!body.ok) return body;
    return ok({ type: "comment:set", id: id.value, atMs: atMs.value, body: body.value });
  },

  "comment:remove": (source) => {
    const id = readInteger(source, "id");
    return id.ok ? ok({ type: "comment:remove", id: id.value }) : id;
  },

  "asset:openExternally": (source) => {
    const id = readAssetId(source, "id");
    return id.ok ? ok({ type: "asset:openExternally", id: id.value }) : id;
  },

  "asset:reveal": (source) => {
    const id = readAssetId(source, "id");
    return id.ok ? ok({ type: "asset:reveal", id: id.value }) : id;
  },

  "asset:copyPath": (source) => {
    const ids = readAssetIdArray(source, "ids");
    return ids.ok ? ok({ type: "asset:copyPath", ids: ids.value }) : ids;
  },

  "asset:copyFiles": (source) => {
    const ids = readAssetIdArray(source, "ids");
    return ids.ok ? ok({ type: "asset:copyFiles", ids: ids.value }) : ids;
  },

  "asset:copyImage": (source) => {
    const id = readAssetId(source, "id");
    return id.ok ? ok({ type: "asset:copyImage", id: id.value }) : id;
  },

  "asset:dragOut": (source) => {
    const ids = readAssetIdArray(source, "ids");
    return ids.ok ? ok({ type: "asset:dragOut", ids: ids.value }) : ids;
  },

  "handoff:cost": () => ok({ type: "handoff:cost" }),

  "assets:trash": (source) => {
    const ids = readAssetIdArray(source, "ids");
    return ids.ok ? ok({ type: "assets:trash", ids: ids.value }) : ids;
  },

  "assets:restore": (source) => {
    const ids = readAssetIdArray(source, "ids");
    return ids.ok ? ok({ type: "assets:restore", ids: ids.value }) : ids;
  },

  "assets:remove": (source) => {
    const ids = readAssetIdArray(source, "ids");
    return ids.ok ? ok({ type: "assets:remove", ids: ids.value }) : ids;
  },

  "assets:emptyTrash": () => ok({ type: "assets:emptyTrash" }),

  "library:reclaimable": () => ok({ type: "library:reclaimable" }),

  "library:reclaim": () => ok({ type: "library:reclaim" }),

  "assets:export": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    const destination = readNonEmpty(source, "destination");
    if (!destination.ok) return destination;
    return ok({ type: "assets:export", ids: ids.value, destination: destination.value });
  },

  "assets:transfer": (source) => {
    const ids = readAssetIdArray(source, "ids");
    if (!ids.ok) return ids;
    if (ids.value.length === 0) return bad("ids: expected at least one");
    const target = readNonEmpty(source, "target");
    if (!target.ok) return target;
    const take = readOneOf(source, "take", TAKES);
    if (!take.ok) return take;
    const password = readOptionalString(source, "password");
    if (!password.ok) return password;
    return ok({
      type: "assets:transfer",
      ids: ids.value,
      target: target.value,
      take: take.value,
      ...(password.value === undefined ? {} : { password: password.value }),
    });
  },

  "assets:transferCancel": () => ok({ type: "assets:transferCancel" }),

  "import:cancel": () => ok({ type: "import:cancel" }),

  "import:received": (source) => {
    const path = readNonEmpty(source, "path");
    if (!path.ok) return path;
    const folder = readNullable(source, "folder", readFolderIn);
    if (!folder.ok) return folder;
    return ok({ type: "import:received", path: path.value, folder: folder.value });
  },

  "import:paths": (source) => {
    const paths = readStringArray(source, "paths");
    if (!paths.ok) return paths;
    if (paths.value.length === 0) return bad("paths: expected at least one");
    if (paths.value.some((path) => path.trim() === "")) {
      return bad("paths: expected non-empty strings");
    }
    const take = readOneOf(source, "take", TAKES);
    if (!take.ok) return take;
    const tags = readStringArray(source, "tags");
    if (!tags.ok) return tags;
    // `null` is an import into no folder at all, which is what an import made
    // outside one does (ADR-0037 §2).
    const folder = readNullable(source, "folder", readFolderIn);
    if (!folder.ok) return folder;
    return ok({
      type: "import:paths",
      paths: paths.value,
      take: take.value,
      tags: tags.value,
      folder: folder.value,
    });
  },

  "import:fileDuplicates": (source) => {
    const folder = readNullable(source, "folder", readFolderIn);
    return folder.ok ? ok({ type: "import:fileDuplicates", folder: folder.value }) : folder;
  },

  "eagle:survey": (source) => {
    const path = readNonEmpty(source, "path");
    return path.ok ? ok({ type: "eagle:survey", path: path.value }) : path;
  },

  "eagle:import": (source) => {
    const path = readNonEmpty(source, "path");
    if (!path.ok) return path;
    const take = readOneOf(source, "take", TAKES);
    if (!take.ok) return take;
    return ok({ type: "eagle:import", path: path.value, take: take.value });
  },

  "derive:status": () => ok({ type: "derive:status" }),

  "derive:retry": (source) => {
    // `null` releases everything parked; a string releases only what is parked
    // on that reason.
    const reason = readNullable(source, "reason", readNonEmpty);
    if (!reason.ok) return reason;
    return ok({ type: "derive:retry", reason: reason.value });
  },

  "derive:retryAsset": (source) => {
    const id = readAssetId(source, "id");
    return id.ok ? ok({ type: "derive:retryAsset", id: id.value }) : id;
  },

  "derive:onScreen": (source) => {
    const ids = readAssetIdArray(source, "ids");
    return ids.ok ? ok({ type: "derive:onScreen", ids: ids.value }) : ids;
  },

  "capability:install": (source) => {
    // Validated against the two-element list rather than against a string that
    // looks safe: this is the request that starts a process (ADR-0042 §4).
    const backend = readOneOf(source, "backend", INSTALLABLE_BACKENDS);
    return backend.ok ? ok({ type: "capability:install", backend: backend.value }) : backend;
  },

  "derive:failures": (source) => {
    const state = readOneOf(source, "state", STALLED_STATES);
    return state.ok ? ok({ type: "derive:failures", state: state.value }) : state;
  },

  "clipboard:copyText": (source) => {
    // Non-empty: putting an empty string on the clipboard silently destroys
    // whatever was there, which is never what a button meant.
    const text = readNonEmpty(source, "text");
    return text.ok ? ok({ type: "clipboard:copyText", text: text.value }) : text;
  },

  "dialog:chooseImport": (source) => {
    const what = readOneOf(source, "what", IMPORT_SUBJECTS);
    return what.ok ? ok({ type: "dialog:chooseImport", what: what.value }) : what;
  },

  "dialog:chooseSubtitle": () => ok({ type: "dialog:chooseSubtitle" }),

  "dialog:chooseEagle": () => ok({ type: "dialog:chooseEagle" }),

  "dialog:openLibrary": () => ok({ type: "dialog:openLibrary" }),
  "dialog:chooseLocation": () => ok({ type: "dialog:chooseLocation" }),
};

/**
 * The most rows one request may ask for.
 *
 * Not a performance guess: `DEFAULT_PAGE_LIMIT` is 100, a screen of grid with
 * room to scroll into, and this is two orders above it. Anything larger is a
 * caller that meant to page and did not.
 */
export const MAX_PAGE_LIMIT = 10_000;

/**
 * A folder id, refused here when it could not be one.
 *
 * Rowids start at one, so zero and below are not a folder that has been deleted
 * but a number that was never an id — the same distinction `readMoment` draws
 * below. Whether the folder still exists is the engine's to answer, and it
 * raises rather than inventing one.
 */
/**
 * A string that may be left out. A password is the only one so far, and it is
 * read as given: whitespace is a character somebody may have meant.
 */
function readOptionalString(
  source: Record<string, unknown>,
  field: string,
): Checked<string | undefined> {
  return source[field] === undefined ? ok(undefined) : readString(source, field);
}

function readFolder(source: Record<string, unknown>): Checked<number> {
  return readFolderIn(source, "folder");
}

/** A tag group id: an integer from one, as every id the journal mints (RL-17). */
function readGroupIn(source: Record<string, unknown>, key: string): Checked<number> {
  const group = readInteger(source, key);
  if (!group.ok) return group;
  if (group.value < 1) return bad(`${key}: expected a tag group id`);
  return group;
}

/** The same check under whatever key names the folder. */
function readFolderIn(source: Record<string, unknown>, key: string): Checked<number> {
  const folder = readInteger(source, key);
  if (!folder.ok) return folder;
  if (folder.value < 1) return bad(`${key}: expected a folder id`);
  return folder;
}

/**
 * A moment into a medium: milliseconds, or `null` for a comment about the asset.
 *
 * Refused here rather than left to the engine, unlike a rating's range: a
 * negative offset is not a value out of bounds but a number that cannot mean
 * anything, and the same check runs again where the journal is written
 * (`op.ts`) because that is the side that has to survive a replay.
 */
function readMoment(source: Record<string, unknown>): Checked<number | null> {
  const at = readNullable(source, "atMs", readInteger);
  if (!at.ok) return at;
  if (at.value !== null && at.value < 0) return bad("atMs: expected zero or more milliseconds");
  return at;
}

/** A cursor as it arrives: `null`, or the two fields a previous page handed out. */
/**
 * The filter bar's three facets, checked one field at a time (ADR-0035).
 *
 * A star is checked against the five the schema has rather than against a
 * range: `rating:0` is not unrated, it is a value the grammar refuses, and a
 * message that gets past here would be refused deeper down where nothing can
 * say which field was wrong.
 */
function readFacets(value: unknown): Checked<WireFacets> {
  if (!isRecord(value)) return bad("facets: expected an object");
  const tags = readStringArray(value, "tags");
  if (!tags.ok) return tags;
  const exts = readStringArray(value, "exts");
  if (!exts.ok) return exts;
  const unrated = readBoolean(value, "unrated");
  if (!unrated.ok) return unrated;
  const tagRule = readOneOf(value, "tagRule", TAG_RULES);
  if (!tagRule.ok) return tagRule;

  const stars = value["stars"];
  if (!Array.isArray(stars)) return bad("facets.stars: expected an array");
  const checked: WireStars[] = [];
  for (const star of stars) {
    if (typeof star !== "number" || !STARS.includes(star as WireStars)) {
      return bad(`facets.stars: expected one of ${STARS.join(", ")}`);
    }
    checked.push(star as WireStars);
  }

  return ok({
    tags: tags.value,
    tagRule: tagRule.value as WireTagRule,
    stars: checked,
    unrated: unrated.value,
    exts: exts.value,
  });
}

function readCursor(value: unknown): Checked<WireCursor | null> {
  if (value === null) return ok(null);
  if (!isRecord(value)) return bad("expected null or an object");
  // The key is whatever the order made of the last row (ADR-0039 §4) — a
  // timestamp, a size, a folded name, a rotated id — so this checks that it
  // is one of the two things a sort key can be and nothing more. A cursor is
  // the engine's own words handed back; validating its *meaning* here would be
  // the contract holding a second opinion about the order.
  const key = value["key"];
  if (typeof key !== "number" && typeof key !== "string") {
    return bad("key: expected a number or a string");
  }
  if (typeof key === "number" && !Number.isFinite(key)) return bad("key: expected a finite number");
  const id = readAssetId(value, "id");
  if (!id.ok) return id;
  const section = readOneOf(value, "section", SECTIONS);
  if (!section.ok) return section;
  return ok({ key, id: id.value, section: section.value });
}

/** The order a page is asked for, or `null` for the default (ADR-0039). */
function readSort(value: unknown): Checked<WireSort | null> {
  if (value === null) return ok(null);
  if (!isRecord(value)) return bad("expected null or an object");
  const key = readOneOf(value, "key", SORT_KEYS);
  if (!key.ok) return key;
  const descending = readBoolean(value, "descending");
  if (!descending.ok) return descending;
  const seed = readInteger(value, "seed");
  if (!seed.ok) return seed;
  // Negative seeds are refused rather than folded: a frontend that rolls one is
  // rolling a random number, and a negative one is a sign it rolled something
  // else.
  if (seed.value < 0) return bad("seed: expected zero or more");
  return ok({ key: key.value as SortKey, descending: descending.value, seed: seed.value });
}

/** The two halves of "no picture", as `derive:failures` accepts them. */
const STALLED_STATES = ["failed", "blocked"] as const;

export const REQUEST_TYPES = Object.keys(REQUEST_VALIDATORS) as RequestType[];

export function isRequestType(value: string): value is RequestType {
  return Object.hasOwn(REQUEST_VALIDATORS, value);
}

/**
 * Validates one request from an untrusted value.
 *
 * The `type` is read first so an unknown one is reported as itself rather than
 * as a missing field of whatever member happened to be tried.
 */
export function checkRequest(value: unknown): Checked<Request> {
  if (!isRecord(value)) return bad("expected an object");
  const type = value["type"];
  if (typeof type !== "string") return bad("type: expected a string");
  if (!isRequestType(type)) return bad(`type: unknown request "${type}"`);
  // Every validator returns its own member, and every member is a `Request`.
  return within(type, REQUEST_VALIDATORS[type](value) as Checked<Request>);
}
