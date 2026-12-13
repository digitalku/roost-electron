import type {
  AssetCard,
  EventOf,
  HandoffCost,
  ImportSubject,
  LibraryStats,
  LibrarySummary,
  RemoteConnectionState,
  SidebarFolderRow,
  SidebarRow,
  SidebarTypeRow,
  WireEagleReport,
  WireFacets,
  WirePlaceView,
  WireProblem,
  WireRecentLibrary,
  WireSettings,
  WireSidebar,
  WireSort,
  WireSplitQuery,
  WireTagRule,
} from "@roost/contract";
import { LIBRARY_SUFFIX } from "@roost/contract";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import wordmark from "../../../../assets/brand/roost-logo-dark.svg";
import { AboutDialog } from "./AboutDialog.js";
import { AddMenu } from "./AddMenu.js";
import { AppMenu } from "./AppMenu.js";
import { markFirstPaint } from "./bench/bench.js";
import { invoke, onEvent } from "./bridge.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { Credit } from "./Credit.js";
import { DeriveStatus, useDeriveStatus } from "./DeriveStatus.js";
import { dragGoesOut, dragOutEnded, dragOutStarted } from "./dnd.js";
import { FolderExportStatus, useFolderExport } from "./FolderExport.js";
// roost-props (temporary): Export file properties… (ADR-0081).
import {
  FolderPropertiesExportStatus,
  useFolderPropertiesExport,
} from "./FolderPropertiesExport.js";
import { FilterBar } from "./filter/FilterBar.js";
import { useFacetScope } from "./filter/vocabulary.js";
import { childrenOf, parentOf } from "./folders.js";
import { bytes, counted } from "./format.js";
import { AssetContextMenu, copiedLine } from "./grid/AssetContextMenu.js";
import { type FolderTiles, Grid, type ScrollMemory } from "./grid/Grid.js";
import { GRID_VIEWS, type GridView, isGridView, ZOOMS, zoomBy, zoomFor } from "./grid/layout.js";
import { useAssetPages } from "./grid/paging.js";
import { placeOf, seededPlaceViews, viewOf, withView } from "./grid/placeView.js";
import { SelectionStore } from "./grid/selection.js";
import { percentOf, TransferStatus, useTransfer } from "./grid/TransferStatus.js";
import {
  assets,
  type ConfirmRequest,
  deletedFolderLine,
  type RowChange,
  type TrashFolder,
  useTrashActions,
} from "./grid/trash-actions.js";
import { ViewMenu } from "./grid/ViewMenu.js";
import { DropZone } from "./import/DropZone.js";
import { DuplicatesDialog } from "./import/DuplicatesDialog.js";
import { EagleDialog } from "./import/EagleDialog.js";
import { type Importing, useImport } from "./import/useImport.js";
import { Inspector } from "./inspector/Inspector.js";
import { JournalNotice } from "./JournalNotice.js";
import { isTyping } from "./keyboard.js";
import { ConnectForm } from "./library/ConnectForm.js";
import { type Opening, OpeningStatus, openingName } from "./library/OpeningStatus.js";
import { type PasswordChange, PasswordDialog } from "./library/PasswordDialog.js";
import { PasswordPrompt } from "./library/PasswordPrompt.js";
import { RecentList } from "./library/RecentList.js";
import { RenameLibraryDialog } from "./library/RenameLibraryDialog.js";
import { RemoteContext } from "./library/remote.js";
import { ShareDialog } from "./library/ShareDialog.js";
import { NavButtons } from "./NavButtons.js";
import { NewFileDialog } from "./NewFileDialog.js";
import { INSPECTOR, PaneResizer, SIDEBAR } from "./PaneResizer.js";
import { PreviewPane } from "./preview/PreviewPane.js";
import { type Loudness, sound } from "./preview/sound.js";
import { useReclaim } from "./reclaim.js";
import { SearchField } from "./search/SearchField.js";
import { useExpansion } from "./sidebar/expansion.js";
import { FolderDialog, type FolderDialogProps } from "./sidebar/FolderDialog.js";
import { Sidebar } from "./sidebar/Sidebar.js";
import { TagsPage } from "./tags/TagsPage.js";
import { canTravel, NO_TRAIL, record, type Source, type Trail, travel } from "./trail.js";

/**
 * A query nobody has read yet: no place, no facets, and describable.
 *
 * The starting state of the filter bar, and what a failed read leaves standing.
 * Frozen at module scope so it is one object — it is a `useState` initial value
 * and a ref's, and a fresh one per render would be a fresh dependency too.
 */
/** What a library has before anything has been changed in it (ADR-0019). */
const DEFAULT_LOOK: Omit<WireSettings, "placeViews"> = {
  showSubfolderContents: false,
  fitVideoToWindow: false,
  mediaVolume: 100,
  mediaMuted: false,
  sortKey: "added",
  sortDescending: true,
  gridView: "icons",
  matchImageProportions: true,
  gridZooms: {},
  showFolders: true,
  showSidebar: true,
  showInspector: true,
  sidebarWidth: SIDEBAR.fallback,
  inspectorWidth: INSPECTOR.fallback,
  handOutByName: true,
};
const DEFAULT_SETTINGS: WireSettings = {
  ...DEFAULT_LOOK,
  placeViews: seededPlaceViews(DEFAULT_LOOK),
};

/**
 * How long a volume gesture has to be still before it is written (ADR-0024 §9).
 *
 * Long enough that a slider drag is one write at each end of it, short enough
 * that letting go and closing the window keeps the value. Not measured and not
 * worth measuring: the cost it guards against is a file write, and any number
 * in this neighbourhood removes it.
 */
const VOLUME_SETTLE_MS = 400;

/**
 * How many pages the window fetches towards an asset a name in the duplicates
 * dialog asked for (ADR-0075 §3.2): 5,000 assets. Beyond that it is left to be
 * scrolled to, rather than paging the window there unasked.
 */
const MAX_PICK_PAGES = 50;

/**
 * A shuffle the window has not shown: any seed is one (ADR-0039 §11), and the
 * one on screen is stepped over so that rolling never gives back the order it
 * had, which would read as a shuffle that did not happen.
 */
function rollSeed(previous?: number): number {
  for (;;) {
    const seed = Math.floor(Math.random() * 2 ** 32);
    if (seed !== previous) return seed;
  }
}

/** The order a menu draws while the library is still being asked for its own. */
const DEFAULT_ORDER: WireSort = { key: "added", descending: true, seed: 0 };

const NO_SPLIT: WireSplitQuery = {
  place: "",
  facets: { tags: [], tagRule: "any", stars: [], unrated: false, exts: [] },
  // No folder named, so nothing to reflect: the checkbox shows the library's
  // setting until a folder is opened (ADR-0036).
  subfolders: null,
  representable: true,
};

/**
 * Whether the query itself says how the tags are joined (ADR-0035 §7.2).
 *
 * Below two tags it does not — `tag:olahraga` is the same string under either
 * rule — and the window's own memory is what fills in.
 */
function ruleIsInTheQuery(facets: WireFacets): boolean {
  return facets.tags.length >= 2;
}

/**
 * The facets a picked row implies, over the ones already on.
 *
 * Per facet, not per set: a folder row names no tags, so its click leaves the
 * tag filter standing, while a tag chip names one and replaces it. Which is
 * what "replaces every conjunct the bar does not own" means when the thing
 * being picked happens to own one (ADR-0035 §6).
 */
function merge(held: WireFacets, picked: WireFacets): WireFacets {
  const rating = picked.stars.length > 0 || picked.unrated;
  return {
    tags: picked.tags.length > 0 ? picked.tags : held.tags,
    // A row that names one tag says nothing about the rule, so the one on
    // screen stands. A row that names two does say, and then it wins.
    tagRule: ruleIsInTheQuery(picked) ? picked.tagRule : held.tagRule,
    stars: rating ? picked.stars : held.stars,
    unrated: rating ? picked.unrated : held.unrated,
    exts: picked.exts.length > 0 ? picked.exts : held.exts,
  };
}

/**
 * The window, at the point where it can open a library and say what is in it.
 *
 * Deliberately small: the grid, the sidebar, and the inspector are the rest of
 * M3, and each arrives with its own contract members. What this proves is the
 * whole path — renderer to preload to main to engine and back — with the
 * sandbox on.
 *
 * A library is a folder called `<Name>.roost` (ADR-0014). The renderer never
 * builds that path: it sends a location and a name, and the engine — the side
 * with a filesystem — joins them.
 */

interface Opened {
  readonly summary: LibrarySummary;
  readonly stats: LibraryStats;
}

/** Declared out here so the grid's effect does not start over on every render. */
const tellOnScreen = (ids: readonly string[]): void => {
  void invoke({ type: "derive:onScreen", ids });
};

export function App(): React.JSX.Element {
  const [opened, setOpened] = useState<Opened | undefined>();
  const [problem, setProblem] = useState<WireProblem | undefined>();
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState<Opening | undefined>();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [location, setLocation] = useState<string | undefined>();
  const nameField = useRef<HTMLInputElement>(null);
  /**
   * Two counters, because two things go stale at different rates.
   *
   * `generation` changes when a **different library** is open, and the grid
   * throws its pages away on it. `revision` changes on every edit the engine
   * announces, and everything derived — the counts, the sidebar, the match
   * count, the inspector — re-reads on it.
   *
   * Keeping them apart is what stops a keystroke in the note field from
   * re-paging the grid from row one and throwing the scroll position away.
   * The cost is paid twice, and the answer to both is a targeted update rather
   * than a reload: a card the grid holds can go stale in itself — a pinned
   * poster, a rename — which `paging.pinPoster` and `paging.rename` put right,
   * and a *filtered* grid does not drop an asset that has just stopped
   * matching, which `paging.drop` answers for `Ctrl+Delete`, a drag out of a
   * folder, and this window's own trashing (`expectRows`). `TODO.md` §M3
   * records what is left.
   */
  const [generation, setGeneration] = useState(0);
  const [revision, setRevision] = useState(0);
  const [recent, setRecent] = useState<readonly WireRecentLibrary[]>([]);
  /** The library whose folder left its path while it was open, if that is why the picker is up. */
  const [lost, setLost] = useState<EventOf<"library:lost"> | undefined>();
  /** The machine the lost library was on, when it was another (ADR-0074 §3.8). */
  const [lostRemote, setLostRemote] = useState<string | undefined>();
  /** The picker's *Connect to a Roost on this network…* form is open. */
  const [connecting, setConnecting] = useState(false);
  // A library that answered `password_required`, and whether the last answer
  // to it was wrong (ADR-0071 §3.2). The text typed is never held here.
  const [unlocking, setUnlocking] = useState<
    { readonly path: string; readonly name: string; readonly wrong: boolean } | undefined
  >();

  // Focus moved deliberately, in the frame after the form appears, rather than
  // with `autoFocus`: this form opens in response to a click, so putting the
  // caret in it is finishing what the click started.
  useEffect(() => {
    if (creating) nameField.current?.focus();
  }, [creating]);

  /**
   * The counts that decide whether the grid's pages are still valid.
   *
   * A ref rather than reading them back out of `opened` inside a state updater:
   * an updater must be pure, and deciding whether to bump another piece of
   * state inside one is exactly the impurity React is entitled to run twice.
   *
   * Two numbers, not one. `assets` counts every row, trashed ones included, so
   * trashing something leaves it unchanged — and the grid would keep showing an
   * asset that has just stopped matching every query it is in (ADR-0022).
   */
  const lastCounts = useRef<{ assets: number; trashed: number } | undefined>(undefined);

  const readStats = useCallback(async (summary: LibrarySummary, sameLibrary = false) => {
    const stats = await invoke({ type: "library:stats" });
    if (!stats.ok) return setProblem(stats.problem);

    // A different asset count means rows were added or removed — by an import
    // here, by another window, or by the CLI — and the grid's pages are then
    // wrong rather than merely stale. A different trash count means the same
    // thing without the total moving. Anything that leaves both alone (a
    // rating, a note, a tag) does not throw the pages away.
    const rowsChanged =
      !sameLibrary ||
      lastCounts.current?.assets !== stats.value.assets ||
      lastCounts.current?.trashed !== stats.value.trashed;
    lastCounts.current = { assets: stats.value.assets, trashed: stats.value.trashed };

    setProblem(undefined);
    setOpened({ summary, stats: stats.value });
    setRevision((n) => n + 1);
    if (rowsChanged) setGeneration((n) => n + 1);
  }, []);

  /**
   * This window is about to move the counts itself, and has already taken the
   * rows out of its grid (`useTrashActions`).
   *
   * Moving the expected counts first is what makes the re-read that follows
   * agree with them, so the grid keeps its pages and its scroll position
   * instead of starting again from the top (reported 2026-10-05). Anything
   * else that moved them at the same moment — another window, the CLI — makes
   * them disagree, and the grid re-pages as it always did.
   */
  const expectRows = useCallback((change: RowChange) => {
    const counts = lastCounts.current;
    if (counts === undefined) return;
    lastCounts.current = {
      assets: counts.assets + change.assets,
      trashed: counts.trashed + change.trashed,
    };
  }, []);

  // Read whenever the picker could be on screen, including after a library is
  // closed — the one just closed belongs at the top of the list, and asking the
  // engine is cheaper than keeping a second copy in step with it.
  useEffect(() => {
    if (opened !== undefined) return;
    void (async () => {
      const list = await invoke({ type: "recent:list" });
      if (list.ok) setRecent(list.value);
    })();
  }, [opened]);

  // Whatever the engine already holds. A window reopened after a reload finds
  // its library still open, because the engine outlives the page.
  useEffect(() => {
    void (async () => {
      const current = await invoke({ type: "library:current" });
      if (current.ok && current.value !== null) await readStats(current.value);
    })();
  }, [readStats]);

  // The counts are derived, so the only way to keep them true is to re-read
  // them. An event carrying them would be a second copy to keep in step.
  useEffect(
    () =>
      onEvent((event) => {
        if (event.type === "library:changed" && opened !== undefined) {
          void readStats(opened.summary, true);
        }
        // From whichever window asked, this one included (ADR-0056 §3.2). The
        // folder and its name are all that changed, so the grid keeps its pages.
        if (event.type === "library:renamed" && opened !== undefined) {
          void readStats({ ...opened.summary, root: event.root, name: event.name }, true);
        }
        // The engine has already closed it (ADR-0056 §3.4).
        if (event.type === "library:lost") {
          setLostRemote(opened?.summary.remote);
          setOpened(undefined);
          setProblem(undefined);
          setLost(event);
        }
      }),
    [opened, readStats],
  );

  // Only while an open is in flight: a fold is the one part of opening that has
  // a number to show, and the engine sends it before its reply does.
  const isOpening = opening !== undefined;
  useEffect(() => {
    if (!isOpening) return;
    return onEvent((event) => {
      if (event.type !== "library:folding") return;
      const fraction = event.total === 0 ? 1 : event.done / event.total;
      setOpening((current) => (current === undefined ? current : { ...current, fraction }));
    });
  }, [isOpening]);

  /**
   * Opens a library by path.
   *
   * Shared by the dialog and by a recent row rather than written twice: the
   * engine records the open either way, so two call sites would be two chances
   * for them to diverge about what opening means.
   */
  const openPath = async (path: string, password?: string, name?: string) => {
    setLost(undefined);
    setBusy(true);
    const known = recent.find((entry) => entry.root === path);
    const shown = name ?? known?.name ?? openingName(path, LIBRARY_SUFFIX);
    setOpening({ name: shown, fraction: undefined });
    const outcome = await invoke({
      type: "library:open",
      path,
      ...(password === undefined ? {} : { password }),
    });
    setBusy(false);
    setOpening(undefined);
    if (!outcome.ok) {
      setOpened(undefined);
      // Not a failure to report: the library is asking, and the prompt is the
      // answer. A wrong password asks again, saying so.
      const code = outcome.problem.code;
      if (code === "password_required" || code === "password_wrong") {
        setProblem(undefined);
        return setUnlocking({ path, name: shown, wrong: code === "password_wrong" });
      }
      setUnlocking(undefined);
      // The recent list is the likeliest way to reach a library that has been
      // moved since it was last opened, so it is re-read on a failure: the row
      // that just failed comes back marked missing rather than looking fine.
      const list = await invoke({ type: "recent:list" });
      if (list.ok) setRecent(list.value);
      return setProblem(outcome.problem);
    }
    setUnlocking(undefined);
    await readStats(outcome.value);
  };

  const openLibrary = async () => {
    setBusy(true);
    const chosen = await invoke({ type: "dialog:openLibrary" });
    setBusy(false);
    if (!chosen.ok) return setProblem(chosen.problem);
    // Cancelled: leave the screen exactly as it was.
    if (chosen.value === null) return;
    await openPath(chosen.value);
  };

  const forget = async (root: string) => {
    const list = await invoke({ type: "recent:forget", root });
    if (list.ok) setRecent(list.value);
  };

  const pin = async (root: string, pinned: boolean) => {
    const list = await invoke({ type: "recent:pin", root, pinned });
    if (list.ok) setRecent(list.value);
  };

  const chooseLocation = async () => {
    const chosen = await invoke({ type: "dialog:chooseLocation" });
    if (!chosen.ok) return setProblem(chosen.problem);
    if (chosen.value !== null) setLocation(chosen.value);
  };

  const save = async () => {
    if (location === undefined || name.trim() === "") return;
    setBusy(true);
    const outcome = await invoke({ type: "library:create", parent: location, name });
    setBusy(false);
    if (!outcome.ok) return setProblem(outcome.problem);

    setCreating(false);
    setName("");
    setLocation(undefined);
    setLost(undefined);
    await readStats(outcome.value);
  };

  const close = async () => {
    await invoke({ type: "library:close" });
    setOpened(undefined);
    setProblem(undefined);
  };

  if (opened !== undefined) {
    return (
      <RemoteContext.Provider value={opened.summary.remote}>
        <LibraryView
          opened={opened}
          generation={generation}
          revision={revision}
          onClose={() => void close()}
          onImported={() => void readStats(opened.summary)}
          onLeaving={expectRows}
          problem={problem}
        />
      </RemoteContext.Provider>
    );
  }

  if (creating) {
    return (
      <Frame>
        <section className="panel">
          <h1>New library</h1>
          <p>
            The library is a folder called <code>{fileName(name)}</code>. Everything it holds lives
            inside it, and nothing outside it is ever written to.
          </p>

          <label className="field" htmlFor="library-name">
            <span className="field-label">Name</span>
            <input
              id="library-name"
              placeholder="Holiday Photos"
              spellCheck={false}
              value={name}
              ref={nameField}
              onChange={(changed) => setName(changed.target.value)}
            />
          </label>

          <div className="field">
            <span className="field-label">Location</span>
            <output className="chosen">{location ?? "Not chosen yet"}</output>
            <button type="button" onClick={() => void chooseLocation()}>
              Choose…
            </button>
          </div>

          <div className="actions">
            <button
              type="button"
              onClick={() => {
                setCreating(false);
                setProblem(undefined);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              data-variant="primary"
              disabled={busy || location === undefined || name.trim() === ""}
              onClick={() => void save()}
            >
              Save
            </button>
          </div>
          {problem !== undefined && <Problem problem={problem} />}
        </section>
      </Frame>
    );
  }

  return (
    <Frame>
      <section className="panel">
        {/*
          The wordmark rather than the word. `assets/brand/` holds both
          variants; this is the one for a dark ground, which is the only ground
          the window has while `index.html` pins the theme (`TODO.md` §3). When
          the theme follows the system, this becomes a pair.
        */}
        <h1 className="brand">
          <img src={wordmark} alt="Roost" width={235} height={64} draggable={false} />
        </h1>
        <p>
          A library is a folder ending in <code>{LIBRARY_SUFFIX}</code>. Open one you already have,
          or make a new one.
        </p>
        <div className="actions">
          <button
            type="button"
            data-variant="primary"
            disabled={busy}
            onClick={() => void openLibrary()}
          >
            Open library…
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setCreating(true);
              setProblem(undefined);
            }}
          >
            New library…
          </button>
          <button
            type="button"
            disabled={busy || connecting}
            onClick={() => {
              setConnecting(true);
              setProblem(undefined);
            }}
          >
            Connect to a Roost on this network…
          </button>
        </div>
        {connecting && (
          <ConnectForm
            busy={busy}
            onCancel={() => setConnecting(false)}
            onFound={(found) => {
              setConnecting(false);
              void (async () => {
                const list = await invoke({ type: "recent:list" });
                if (list.ok) setRecent(list.value);
                await openPath(found.root, undefined, found.name);
              })();
            }}
          />
        )}
        <OpeningStatus opening={opening} />
        {lost !== undefined && (
          <LostNotice
            lost={lost}
            remote={lostRemote}
            busy={busy}
            onOpen={(root) => void openPath(root)}
          />
        )}
        {problem !== undefined && <Problem problem={problem} />}
        <RecentList
          entries={recent}
          busy={busy}
          onOpen={(root) => void openPath(root)}
          onForget={(root) => void forget(root)}
          onPin={(root, pinned) => void pin(root, pinned)}
        />
        {unlocking !== undefined && (
          <PasswordPrompt
            name={unlocking.name}
            wrong={unlocking.wrong}
            busy={busy}
            onSubmit={(password) => void openPath(unlocking.path, password, unlocking.name)}
            onCancel={() => setUnlocking(undefined)}
          />
        )}
      </section>
    </Frame>
  );
}

/** The window frame: whatever is on screen, over the status bar. */
function Frame({
  summary,
  children,
}: {
  readonly summary?: LibrarySummary;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="app">
      {children}
      <Credit />
      <footer className="status">
        <span>{summary === undefined ? "No library open" : `schema ${summary.schemaVersion}`}</span>
        <span className="path">{summary?.root ?? ""}</span>
      </footer>
    </div>
  );
}

/**
 * An import while it runs (ADR-0055): counting, then a bar in bytes with the ×
 * that stops it, then the thumbnails.
 *
 * The × is not drawn for the thumbnails. By then the files are in, and the
 * pictures are the derive queue's, whose own × pauses it (ADR-0049) — two ×
 * in one status bar meaning two different things would be one too many.
 */
function ImportRunning({ importing }: { readonly importing: Importing }): React.JSX.Element {
  const { progress, stopping, cancel } = importing;
  if (progress !== undefined && progress.thumbnails > 0) {
    return (
      <span className="status-job">
        Thumbnails… {counted(progress.thumbnails)} of {counted(progress.imported)}
      </span>
    );
  }

  // What is *finished*, over the total the count found. `scanned` alone was
  // the walk's own queue — it jumps by a batch of five hundred and then sits
  // still, which reads as five hundred files done in an instant.
  const done =
    progress === undefined ? 0 : progress.imported + progress.duplicates + progress.failed;
  const percent =
    progress === undefined
      ? 0
      : percentOf({
          done,
          total: progress.total,
          bytesDone: progress.bytesDone,
          bytesTotal: progress.bytesTotal,
        });
  const said = stopping
    ? "Stopping… what has arrived stays"
    : progress === undefined
      ? "Importing…"
      : progress.counting
        ? // Nothing has been read yet: the sources are being counted so that
          // the bar has a total from its first byte (ADR-0055 §3.1).
          `Counting… ${counted(progress.total)} files · ${bytes(progress.bytesTotal)}`
        : [
            `Importing… ${percent}%`,
            ...(progress.bytesTotal > 0
              ? [`${bytes(progress.bytesDone)} of ${bytes(progress.bytesTotal)}`]
              : []),
            `${counted(done)} of ${counted(progress.total)}`,
          ].join(" · ");
  const measured = progress !== undefined && !progress.counting;

  return (
    <>
      <span className="status-job status-transfer">
        {measured && (
          <span
            className="status-meter"
            role="progressbar"
            aria-label="Importing"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <span className="status-meter-fill" style={{ width: `${percent}%` }} />
          </span>
        )}
        {said}
      </span>
      {!stopping && (
        <button
          type="button"
          className="status-job status-job-action"
          aria-label="Stop importing"
          title="Stop — what has arrived stays, and importing again brings the rest."
          onClick={cancel}
        >
          ×
        </button>
      )}
    </>
  );
}

/**
 * One row for the running job, and one for what it did (`UI_SPEC.md` §3, §8).
 *
 * Progress lives in the status bar rather than in a toast, because a toast is
 * for something that has finished — an import of ninety thousand files is not
 * a notification, it is a state the window is in.
 */
function ImportStatus({ importing }: { readonly importing: Importing }): React.JSX.Element | null {
  if (importing.running) return <ImportRunning importing={importing} />;

  if (importing.problem !== undefined) {
    return (
      <button type="button" className="status-job" onClick={importing.dismiss}>
        Import failed: {importing.problem.message} [{importing.problem.code}]
      </button>
    );
  }

  const outcome = importing.outcome;
  if (outcome === undefined) return null;
  if (outcome.kind === "eagle") {
    return (
      <button type="button" className="status-job" onClick={importing.dismiss}>
        {eagleSaid(outcome.report).join(" · ")}
      </button>
    );
  }

  const report = outcome.report;
  const parts = [
    // What arrived stays, and running the import again brings the rest
    // (ADR-0055 §3.3), so a stop reads as a smaller import, not a failed one.
    ...(report.cancelled ? ["Import stopped"] : []),
    `${counted(report.imported)} imported`,
    // Made from the directories brought across (ADR-0058), and said because
    // the sidebar has grown by them without anybody making one.
    ...(report.folders > 0
      ? [report.folders === 1 ? "1 folder made" : `${counted(report.folders)} folders made`]
      : []),
    // What happened to the files themselves, which RL-26 requires be said:
    // a move is not undoable by looking at the library afterwards.
    ...(report.moved > 0 ? [`${counted(report.moved)} moved`] : []),
    ...(report.subtitles > 0
      ? // An attachment nobody asked for by name, made from a filename
        // (ADR-0025 §3) — so the run says it happened.
        [`${counted(report.subtitles)} captioned`]
      : []),
    ...(report.subtitlesUnattached > 0
      ? [`${counted(report.subtitlesUnattached)} subtitles unattached`]
      : []),
    ...(report.failed.length > 0 ? [`${counted(report.failed.length)} failed`] : []),
  ];

  return (
    <>
      <button type="button" className="status-job" onClick={importing.dismiss}>
        {parts.join(" · ")}
      </button>
      {report.duplicates > 0 && (
        // Not a failure: re-importing a folder is the ordinary case, and this
        // build skips a file whose bytes are already here rather than making a
        // second asset of them (ADR-0046 §5). A button of its own, which asks
        // the dialog's question again rather than putting the line away
        // (ADR-0075 §3.4): a dialog dismissed too quickly is not the end of
        // the answer.
        <button
          type="button"
          className="status-job status-job-info"
          title="Show what was already here"
          onClick={importing.askAgain}
        >
          {counted(report.duplicates)} already here
        </button>
      )}
    </>
  );
}

/**
 * What an Eagle import says in the status bar (ADR-0032).
 *
 * The same rule the path import's line follows: only what happened. A library
 * with no comments must not produce "0 comments" — a zero here is a sentence
 * about something the user does not use.
 *
 * `collapsed` is the exception that is always worth saying when it is not zero,
 * because a lower asset count than item count reads as data loss until it is
 * explained.
 */
function eagleSaid(report: WireEagleReport): string[] {
  return [
    ...(report.cancelled ? ["Import stopped"] : []),
    `${counted(report.assets)} from Eagle`,
    ...(report.duplicates > 0 ? [`${counted(report.duplicates)} already here`] : []),
    ...(report.collapsed > 0 ? [`${counted(report.collapsed)} merged by content`] : []),
    ...(report.preserved > 0
      ? // Eagle fills what is empty and never overwrites (ADR-0032 §8). Without
        // this line, an import that left a note alone and one that found no
        // note look identical afterwards.
        [`${counted(report.preserved)} kept as they were`]
      : []),
    ...(report.folders > 0 ? [`${counted(report.folders)} folders`] : []),
    ...(report.comments > 0 ? [`${counted(report.comments)} comments`] : []),
    ...(report.subtitles > 0 ? [`${counted(report.subtitles)} captioned`] : []),
    ...(report.trashed > 0 ? [`${counted(report.trashed)} trashed`] : []),
    ...(report.failed.length > 0 ? [`${counted(report.failed.length)} failed`] : []),
  ];
}

/**
 * Whether Roost can draw this asset itself, or the desktop has to.
 *
 * `other` is the whole test (`UI_SPEC.md` §6): everything Roost has a backend
 * for opens in the window, even while its thumbnail is still being derived.
 * One function, because the double-click and the context menu must agree — a
 * menu whose first row is not what the gesture does is a menu that teaches the
 * wrong thing.
 */
function drawable(assets: readonly AssetCard[], id: string): boolean {
  const card = assets.find((asset) => asset.id === id);
  return card !== undefined && card.kind !== "other";
}

/** Whether an asset is a picture, which is what **Copy image** copies. */
function isPicture(assets: readonly AssetCard[], id: string | undefined): boolean {
  if (id === undefined) return false;
  return assets.find((asset) => asset.id === id)?.kind === "image";
}

/**
 * Whether any of `ids` shows a thumbnail somebody chose, which is what offers
 * **Remove custom thumbnail** (ADR-0060). One pass over the cards rather than a
 * search per id: a selection can be the whole library.
 */
function anyChosen(assets: readonly AssetCard[], ids: readonly string[]): boolean {
  if (ids.length === 0) return false;
  const wanted = new Set(ids);
  return assets.some((asset) => asset.chosenThumbnail && wanted.has(asset.id));
}

/** Whether an asset is the kind a caption track can be attached to (ADR-0025). */
function captionable(assets: readonly AssetCard[], id: string | undefined): boolean {
  if (id === undefined) return false;
  const card = assets.find((asset) => asset.id === id);
  return card !== undefined && (card.kind === "video" || card.kind === "audio");
}

/** Before the first sidebar read lands. A fresh `[]` per render is a new memo. */
const NO_TAGS: readonly SidebarRow[] = [];
const NO_FOLDERS: readonly SidebarFolderRow[] = [];
const NO_TYPES: readonly SidebarTypeRow[] = [];

const EMPTY_LIBRARY = "Nothing in this library yet.";
const NOTHING_MATCHED = "Nothing matches this query.";
// The Trash place is the one query whose empty answer is a *state* rather than
// a failed search — "nothing matches" reads as a query that did not work.
const EMPTY_TRASH = "The trash is empty.";
// And so is what the last import found (ADR-0075 §3.1): empty is an answer about
// the import, or about a library opened since, not a query that failed.
const NOTHING_FOUND = "Nothing the last import met was already here.";

/** `1,234 assets · 3 selected`, with the second half only when there is one. */
function summaryLine(assets: number | undefined, selected: number): string {
  const total =
    assets === undefined ? "counting…" : `${counted(assets)} ${assets === 1 ? "asset" : "assets"}`;
  return selected === 0 ? total : `${total} · ${counted(selected)} selected`;
}

/**
 * What the folder will be called.
 *
 * A filename, not a path: the renderer has no `node:path` and no business
 * joining one. The suffix comes from the contract, which is the only thing
 * both sides import.
 */
function fileName(name: string): string {
  const trimmed = name.trim();
  return trimmed === "" ? `Name${LIBRARY_SUFFIX}` : `${trimmed}${LIBRARY_SUFFIX}`;
}

/**
 * Why the picker is up when nobody closed the library (ADR-0056 §3.4).
 *
 * The engine closed it because its folder left its path, so that nothing would
 * be written to the wrong place. Where the folder was found beside the old one,
 * the way back is one button; where it was not, *Open library…* above is.
 */
function LostNotice({
  lost,
  remote,
  busy,
  onOpen,
}: {
  readonly lost: EventOf<"library:lost">;
  /** The machine it was on, when it was another one (ADR-0074 §3.8). */
  readonly remote: string | undefined;
  readonly busy: boolean;
  readonly onOpen: (root: string) => void;
}): React.JSX.Element {
  const { movedTo, movedName } = lost;
  if (remote !== undefined) {
    return (
      <div className="lost-notice" role="status">
        <p>
          {`${lost.name} on ${remote} is no longer open to this machine: it was closed or stopped being shared there, or this machine was unpaired.`}
        </p>
        <button
          type="button"
          data-variant="primary"
          disabled={busy}
          onClick={() => onOpen(lost.root)}
        >
          Open {lost.name} again
        </button>
      </div>
    );
  }
  return (
    <div className="lost-notice" role="status">
      <p>
        {movedTo === null || movedName === null
          ? `The folder of ${lost.name} was moved, or its drive removed, while it was open. Roost closed it so that nothing would be written to the wrong place.`
          : `${lost.name} was renamed to ${movedName} while it was open. Roost closed it so that nothing would be written to the wrong place.`}
      </p>
      {movedTo !== null && movedName !== null && (
        <button
          type="button"
          data-variant="primary"
          disabled={busy}
          onClick={() => onOpen(movedTo)}
        >
          Open {movedName}
        </button>
      )}
    </div>
  );
}

function Problem({ problem }: { readonly problem: WireProblem }): React.JSX.Element {
  return (
    <p className="problem" role="alert">
      {problem.message} <code>[{problem.code}]</code>
    </p>
  );
}

/**
 * A library, open: the grid, and a status bar that says what is in it.
 *
 * The paging, the selection, and the layout are the grid's; this is the shell
 * around them. The sidebar and the inspector are the rest of M3 and will take
 * the space either side.
 */
function LibraryView({
  opened,
  generation,
  revision,
  onClose,
  onImported,
  onLeaving,
  problem,
}: {
  readonly opened: Opened;
  readonly generation: number;
  readonly revision: number;
  readonly onClose: () => void;
  /** An import added rows, so the grid throws its pages away and starts again. */
  readonly onImported: () => void;
  /** Rows are leaving because of this window, so the grid keeps its pages. */
  readonly onLeaving: (change: RowChange) => void;
  readonly problem: WireProblem | undefined;
}): React.JSX.Element {
  /**
   * The view menu's state, which is the library's rather than the window's
   * (ADR-0039 §7).
   *
   * Read out of `settings` below rather than held here: a `useState` seeded
   * from a value that arrives one round trip later is two sources of truth, and
   * the second one wins for exactly one frame. Icons take the asset's own shape
   * by default because it is the only layout that does not crop, and this is a
   * library of pictures (ADR-0018).
   */
  /**
   * This library's preferences (ADR-0019), read once when one is opened.
   *
   * The filter bar needs *Show subfolder contents* for the case the query
   * cannot answer: no folder on screen means nothing to reflect, and the
   * checkbox then says what the **next** folder opened will show. Exactly the
   * standing the tag rule has, one shelf further out — the library rather than
   * the window, because that is where the user asked for it.
   *
   * The view menu's four are here for a different reason and reach further: a
   * library is a kind of thing, and being asked again on every open is the
   * application forgetting what it was told (ADR-0039 §7). Read **before** the
   * grid pages, because the order is one of them.
   */
  const [settings, setSettings] = useState<WireSettings>(DEFAULT_SETTINGS);
  /**
   * Whether the answer has arrived, which is what the grid waits for.
   *
   * The order is a preference now, so paging before it arrives means paging in
   * the default order, throwing the rows away, and paging again — a hundred
   * rows fetched to be discarded, and a grid that shows the wrong order first.
   * True on a *failure* as well as an answer: a library whose settings cannot
   * be read still has a grid, and it draws in the defaults.
   */
  const [known, setKnown] = useState(false);
  /**
   * Which shuffle `random` shows: the window's, not the library's.
   *
   * Rolled each time a library is opened, at the user's asking on 2026-10-05
   * (ADR-0039 §11), and again when Random is chosen from another order or
   * **Shuffle again** is pressed. Held still otherwise, because the grid pages
   * by it: a seed that moved between two pages would show one asset twice and
   * another not at all. Two windows on one library have one each, as they
   * have one trail each (ADR-0044).
   */
  const [shuffleSeed, setShuffleSeed] = useState(rollSeed);
  /*
   * Keyed on **which library**, not on the object holding it: `opened` is
   * rebuilt whenever the stats are re-read, and re-reading the preferences
   * there would now be a grid that throws its rows away every time somebody
   * imports or renames something.
   */
  const root = opened?.summary.root;
  useEffect(() => {
    setKnown(false);
    if (root === undefined) {
      setSettings(DEFAULT_SETTINGS);
      return;
    }
    setShuffleSeed(rollSeed);
    let current = true;
    void (async () => {
      const outcome = await invoke({ type: "settings:read" });
      if (!current) return;
      if (outcome.ok) {
        setSettings(outcome.value);
        // The loudness is the store's from here on, not this component's
        // (`sound.ts`): it changes on a slider drag, and a preference that
        // re-rendered the window per pixel would be paid for by the grid
        // behind the preview.
        sound.remember({ volume: outcome.value.mediaVolume, muted: outcome.value.mediaMuted });
      }
      setKnown(true);
    })();
    return () => {
      current = false;
      // A library takes its loudness with it, whether it is being closed or
      // swapped: until the next one answers, a player starts where a media
      // element starts on its own.
      sound.remember({ volume: DEFAULT_SETTINGS.mediaVolume, muted: DEFAULT_SETTINGS.mediaMuted });
    };
  }, [root]);

  /**
   * What a named copy costs in this library, which decides whether a drag can
   * leave the window (ADR-0034 §4).
   *
   * A ref rather than state: it is read inside `dragstart` and nothing is
   * drawn from it. `copies` until the answer arrives, which is the answer that
   * can only err towards keeping a drag inside the window.
   */
  const handoff = useRef<HandoffCost>("copies");
  useEffect(() => {
    handoff.current = "copies";
    if (root === undefined) return;
    let current = true;
    void invoke({ type: "handoff:cost" }).then((outcome) => {
      if (current && outcome.ok) handoff.current = outcome.value;
    });
    return () => {
      current = false;
    };
  }, [root]);

  /**
   * The remembered volume, written as the player changes it (ADR-0024 §9).
   *
   * **Leading, then trailing.** Dragging the slider emits a `volumechange` per
   * pixel, and a write each would be a hundred reads and rewrites of one file
   * for one gesture; waiting for the drag to stop and only then writing would
   * lose a mute pressed a moment before the window closed. So the first change
   * of a burst is written straight away and the last is written when the burst
   * settles, and everything between them is dropped.
   *
   * The reply is not applied. It is the whole of `settings.json` as the engine
   * now holds it, and a reply to a write from the middle of a drag would arrive
   * after two more — the store is already ahead of it.
   */
  useEffect(() => {
    let pending: Loudness | undefined;
    let settling: ReturnType<typeof setTimeout> | undefined;

    const write = (): void => {
      const next = pending;
      pending = undefined;
      if (next === undefined) return;
      void invoke({ type: "settings:write", mediaVolume: next.volume, mediaMuted: next.muted });
    };

    const stop = sound.onChange((loudness) => {
      pending = loudness;
      if (settling !== undefined) return;
      write();
      settling = setTimeout(() => {
        settling = undefined;
        write();
      }, VOLUME_SETTLE_MS);
    });

    return () => {
      stop();
      if (settling !== undefined) clearTimeout(settling);
    };
  }, []);

  /**
   * What the last action said, if it said anything.
   *
   * The status bar rather than a dialog: an export that worked is not worth
   * interrupting anyone for, and one that partly did not is not worth losing.
   * It clears when the selection moves *away from* the one it was written
   * against, which is the next thing a person does after acting on one — so it
   * needs no timer, and nothing disappears while still being read.
   *
   * **Stamped with a selection revision rather than cleared on any change.**
   * Trashing says what it did and then clears the selection, because the assets
   * it named are no longer on screen — and a rule that cleared the line on any
   * change would wipe every message the moment it was written. Found by driving
   * a real window: the note was there before the fix and gone after it.
   */
  const [note, setNote] = useState<{ line: string; at: number } | undefined>();
  const [acted, setActed] = useState<WireProblem | undefined>();
  /** How the connection to a library on another machine is doing (ADR-0074 §3.8). */
  const [connection, setConnection] = useState<RemoteConnectionState>("connected");
  useEffect(
    () =>
      onEvent((event) => {
        if (event.type === "remote:connection") setConnection(event.state);
      }),
    [],
  );
  /**
   * What is on screen, as one string.
   *
   * `UI_SPEC.md` §4.2: there is no separate filter state the search field does
   * not know about. A sidebar row hands over its query and this is where it
   * lands; when the search field arrives, it edits this same string.
   */
  const [query, setQuery] = useState("");
  /**
   * The query, read as a place plus the three facets the bar draws (ADR-0035).
   *
   * Derived from `query` and never edited directly — the bar is a **view** of
   * the query, so this follows the string rather than the string following it.
   * Until the first answer arrives it is the empty split, which draws a bar with
   * nothing chosen: the honest state for a query nobody has read yet.
   */
  const [split, setSplit] = useState<WireSplitQuery>(NO_SPLIT);
  /** Which query `split` is the reading of; it lags the query by a round trip. */
  const [splitQuery, setSplitQuery] = useState("");
  /**
   * The place a control already knew when it applied a query (ADR-0066).
   *
   * Every control that joins a place with the bar's facets knows the place
   * before the engine reads it back, and the view menu a place uses must be
   * known **before** the grid pages, because the order is in it. Without this a
   * folder clicked with a tag ticked would page in All assets' order, then
   * again in the folders' once the split arrived.
   */
  const placeHint = useRef({ query: "", place: "" });
  /**
   * How the tag facet joins its values, when the query does not say
   * (ADR-0035 §7.2).
   *
   * The one part of the bar that is not read back out of the query, and
   * deliberately the one part the query cannot express: with fewer than two
   * tags both rules spell the same string. It has the standing the view mode
   * and the zoom have (ADR-0018) — window state, because nothing in the query
   * describes it — and the moment a second tag makes it expressible the string
   * wins, below.
   */
  const [tagRule, setTagRule] = useState<WireTagRule>("any");
  const [sidebar, setSidebar] = useState<WireSidebar | undefined>();
  const [matches, setMatches] = useState<number | undefined>();
  // One store for the life of the view. A new one per render would drop the
  // selection on every keystroke, and every cell's subscription with it.
  const selection = useMemo(() => new SelectionStore(), []);
  // Declared here rather than beside the rest of the pane's state, because
  // `applyQuery` closes the preview and a `useState` below it would be read
  // before it exists.
  const [previewing, setPreviewing] = useState(false);
  /** The grid's offset, kept here because the preview unmounts the grid. */
  const [gridScroll] = useState<ScrollMemory>(() => ({ place: "", top: 0 }));
  /**
   * Whether the tags page is where the grid would be (ADR-0061). Declared here
   * for the preview's reason: `applyQuery` leaves it, because a query applied is
   * a request to look at the grid.
   */
  const [tagsPage, setTagsPage] = useState(false);
  /**
   * Which view menu is on screen (ADR-0066): All assets', Recent's, or the one
   * every folder shares.
   *
   * Read from the place rather than the query, so a folder with a tag ticked is
   * still a folder: from the place a control said it was applying, then from
   * the engine's reading of the query once it has arrived, and until then from
   * the query itself — which is the place whenever nothing is ticked.
   */
  const placeOnScreen = useMemo(
    () =>
      placeHint.current.query === query
        ? placeHint.current.place
        : splitQuery === query
          ? split.place
          : query,
    [query, split, splitQuery],
  );
  const viewPlace = useMemo(() => placeOf(placeOnScreen, sidebar), [placeOnScreen, sidebar]);
  /**
   * The folder a file made or brought in here joins (ADR-0037 §2.3): New file,
   * an import from the Add menu or a drop, a paste, and the parent of Add →
   * New folder.
   *
   * The folder the **place** is, not the query, for the same reason as the
   * view menu: a folder with a tag ticked in the filter bar is still the folder
   * somebody is in, and a file made there that landed in no folder would be a
   * file that vanished from the grid it was made in. `openFolder` stays exact,
   * because the tiles and `Delete` follow the query (ADR-0043 §3, ADR-0067).
   */
  const landing = useMemo(
    () => sidebar?.folders.find((folder) => folder.query === placeOnScreen),
    [sidebar, placeOnScreen],
  );
  const placeView = viewOf(settings, viewPlace);

  /**
   * The view menu's state, read out of the place's settings.
   *
   * `gridView` and `gridZooms` are checked here rather than in the engine: the
   * vocabulary is the interface's, so a view this build does not know falls
   * back to Icons and a zoom that is not one of its view's steps snaps to the
   * nearest (`layout.ts`). An engine that knew what "compact" is would be an
   * engine holding a copy of the interface. **Each view has its own zoom**
   * (ADR-0039 §10), so switching views gives back the size that view was left
   * at.
   */
  const view: GridView = isGridView(placeView.gridView) ? placeView.gridView : "icons";
  const proportional = placeView.matchImageProportions;
  const zoom = zoomFor(view, placeView.gridZooms[view]);
  /*
   * Memoised because it is what makes the grid throw its rows away: `useAssetPages`
   * re-pages when the order changes, and a fresh object every render is a fresh
   * order every render.
   */
  const sort = useMemo<WireSort | undefined>(
    () =>
      known
        ? {
            key: placeView.sortKey,
            descending: placeView.sortDescending,
            seed: shuffleSeed,
          }
        : undefined,
    [known, placeView.sortKey, placeView.sortDescending, shuffleSeed],
  );
  const paging = useAssetPages(query, generation, sort);
  const dropRows = paging.drop;
  const redraw = paging.redraw;
  const derives = useDeriveStatus(revision);
  /**
   * A file changed under an asset, so the cells holding it get a new address.
   *
   * The one card update that is not the result of something this window did
   * (ADR-0047): an application that has never heard of Roost saved over a file,
   * the engine's watcher noticed, and the derive that followed produced a
   * different picture at the same id. Patched rather than re-paged, because a
   * save somewhere else must not throw away a scroll position here.
   */
  useEffect(
    () =>
      onEvent((event) => {
        if (event.type === "assets:derived") redraw(event.assets);
      }),
    [redraw],
  );

  /*
   * Re-read whenever the library changes: the counts are derived, and a stale
   * count beside a live grid is worse than no count. `generation` is the
   * trigger rather than a value the body reads, which is why it looks
   * unnecessary from the outside.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    void (async () => {
      const outcome = await invoke({ type: "library:sidebar" });
      if (outcome.ok) setSidebar(outcome.value);
    })();
  }, [revision]);

  /*
   * The match count is separate work from a page — a page is one screen and a
   * count is every row — so it is asked for once per query rather than once
   * per scroll. `generation` is a trigger here, not a value the body reads.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    let current = true;
    setMatches(undefined);
    void (async () => {
      const outcome = await invoke({ type: "assets:count", query });
      if (current && outcome.ok) setMatches(outcome.value);
    })();
    return () => {
      current = false;
    };
  }, [query, revision]);

  /*
   * The bar reads the query, and the engine does the reading: the grammar has
   * one implementation and it is not in the sandbox (`UI_SPEC.md` §4.1). A
   * query that is still in flight leaves the last answer on screen rather than
   * blanking the chips, which would flicker on every keystroke.
   */
  useEffect(() => {
    let current = true;
    void (async () => {
      const outcome = await invoke({ type: "query:split", query });
      if (current && outcome.ok) {
        setSplit(outcome.value);
        setSplitQuery(query);
      }
    })();
    return () => {
      current = false;
    };
  }, [query]);

  // The query wins whenever it can speak. Typing `tag:a tag:b` by hand moves the
  // toggle, which is what makes the bar a view of the query rather than a thing
  // beside it.
  useEffect(() => {
    if (ruleIsInTheQuery(split.facets)) setTagRule(split.facets.tagRule);
  }, [split]);

  /**
   * Where this window has been (ADR-0044).
   *
   * Recorded from the split the bar already asks for, rather than from a call
   * at every gesture: the engine is the only thing that can say which part of a
   * query is the **place**, and a control added later cannot forget to record
   * something nobody has to remember to do. A facet ticked leaves the place
   * alone and so leaves the trail alone, which is what the user chose on
   * 2026-09-13 — Back is not an undo for the filter bar.
   *
   * Travelling moves the index *first*, so the split that follows names the
   * place already being stood on and `record` hands back what it was given.
   */
  const [trail, setTrail] = useState<Trail>(NO_TRAIL);

  useEffect(() => {
    setTrail((held) => record(held, split.place, source.current));
  }, [split]);

  /** What the bar draws and what a join is built from: the query, then memory. */
  const facets = useMemo(
    () => (ruleIsInTheQuery(split.facets) ? split.facets : { ...split.facets, tagRule }),
    [split.facets, tagRule],
  );

  /**
   * What Tags and Types offer over the place (ADR-0035 §8, §9), asked for only
   * while one of them is open.
   */
  const [scopeWanted, setScopeWanted] = useState(false);
  const scope = useFacetScope(split.place, facets, revision, scopeWanted);

  /**
   * Where the last apply came from (ADR-0044 §3).
   *
   * A ref rather than state, and read by the recorder below rather than by a
   * render: it is the one thing about a navigation that cannot be read back out
   * of the query, because a place typed and a place clicked are the same
   * string. The field applies on a 250ms idle, so without this a query typed at
   * a normal speed would be three or four entries in the history.
   */
  const source = useRef<Source>("control");

  const applyQuery = useCallback(
    (picked: string, from: Source = "control", place?: string) => {
      source.current = from;
      if (place !== undefined) placeHint.current = { query: picked, place };
      // The selection *and the focus* go with the query: what was selected is
      // no longer on screen (`UI_SPEC.md` §4.2).
      selection.reset();
      // And so does the file that was open. A sidebar row is a request to look
      // somewhere else, and a preview left standing over the result draws an
      // asset that is not in it — behind a head with no way back to the grid
      // but Escape (`UI_SPEC.md` §7).
      setPreviewing(false);
      setTagsPage(false);
      setQuery(picked);
    },
    [selection],
  );

  /**
   * Opens the tags page (ADR-0061).
   *
   * **The selection goes first.** The window's own shortcuts act on it —
   * `Delete` trashes it, `Ctrl+C` copies it — and on the page a `Delete` meant
   * for a tag must not reach assets nobody can see. The page stops the keys it
   * handles too; an empty selection is what makes a miss harmless.
   */
  const openTags = useCallback(() => {
    selection.reset();
    setPreviewing(false);
    setTagsPage(true);
  }, [selection]);

  /**
   * What the query is, without the callbacks below re-forming on every change.
   *
   * Both of them are handed to memoised children — the pane and the bar — and a
   * callback that changed identity whenever a facet did would re-render the
   * whole navigation tree on every tick of a checkbox.
   */
  const held = useRef(NO_SPLIT);
  held.current = split;
  const heldFacets = useRef<WireFacets>(NO_SPLIT.facets);
  heldFacets.current = facets;

  /**
   * *Show subfolder contents* was ticked (ADR-0036).
   *
   * Two things, and both are needed. The **setting** is written to the library,
   * which is what decides the term the next folder row carries; the **query on
   * screen** is rewritten to the other depth, so the grid answers now rather
   * than after the next click. A query naming no folder comes back byte for
   * byte and only the setting moves.
   *
   * Held locally first for the same reason the tag rule is: the engine's answer
   * is a round trip away and a checkbox that waited for it would flick back for
   * a frame.
   */
  const applySubfolders = useCallback(
    (on: boolean) => {
      setSettings((held) => ({ ...held, showSubfolderContents: on }));
      void (async () => {
        const written = await invoke({ type: "settings:write", showSubfolderContents: on });
        if (written.ok) setSettings(written.value);
        // The folder term lives in the **place** — a folder is where you are
        // looking, not a filter over it (ADR-0035 §6) — so the rewrite is of
        // the place, and the facets go back on around it.
        const rewritten = await invoke({
          type: "query:subfolders",
          query: held.current.place,
          on,
        });
        if (!rewritten.ok) return;
        const joined = await invoke({
          type: "query:join",
          place: rewritten.value,
          facets: heldFacets.current,
        });
        if (joined.ok) applyQuery(joined.value, "control", rewritten.value);
      })();
    },
    [applyQuery],
  );

  /**
   * *Fit* was pressed in the preview (ADR-0024 §8).
   *
   * One setting and nothing else: unlike *Show subfolder contents* this asks no
   * new question of the library, so there is no query to rewrite and no pane to
   * re-read. Held locally first for the same reason — the engine's answer is a
   * round trip away, and a video that waited for it would be redrawn twice.
   */
  const applyFitVideo = useCallback((on: boolean) => {
    setSettings((held) => ({ ...held, fitVideoToWindow: on }));
    void (async () => {
      const written = await invoke({ type: "settings:write", fitVideoToWindow: on });
      if (written.ok) setSettings(written.value);
    })();
  }, []);

  /**
   * A preference the window draws itself changed, and the library remembers it
   * (ADR-0039 §7, ADR-0028 §6).
   *
   * Held locally first for the same reason every other preference is: the
   * engine's answer is a round trip away, and a grid that waited for it would
   * redraw twice. The `☰`'s panes and widths, which are the library's whatever
   * place is on screen; the view menu's keys belong to a place and go through
   * `applyPlaceView` below (ADR-0066). Neither asks the library a new question,
   * so neither needs anything re-read.
   */
  const applyView = useCallback((patch: Partial<WireSettings>) => {
    setSettings((held) => ({ ...held, ...patch }));
    void (async () => {
      const written = await invoke({ type: "settings:write", ...patch });
      if (written.ok) setSettings(written.value);
    })();
  }, []);

  /**
   * The view menu changed, for the place on screen (ADR-0066).
   *
   * Written with the place named, and drawn first for `applyView`'s reason.
   * The engine writes every place's set on the first change, so one nobody
   * has touched stops following All assets from then on.
   */
  const applyPlaceView = useCallback(
    (patch: Partial<WirePlaceView>) => {
      setSettings((held) => withView(held, viewPlace, patch));
      void (async () => {
        const written = await invoke({ type: "settings:write", place: viewPlace, ...patch });
        if (written.ok) setSettings(written.value);
      })();
    },
    [viewPlace],
  );

  /**
   * `F9` and `F4` show and hide the two side panes (`UI_SPEC.md` §9).
   *
   * Named in the keyboard map since M3 and bound here rather than by the menu
   * that offers them: the keys have to work while the menu is shut, and an
   * accelerator drawn beside an item is a label, not a binding.
   *
   * **No typing guard**, unlike `Ctrl+1..3`. A function key is never a
   * character, so there is no keystroke to take away from a field — and hiding
   * a pane to see more of the grid is exactly the sort of thing somebody does
   * with a hand still in the search field.
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "F9" && event.key !== "F4") return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      applyView(
        event.key === "F9"
          ? { showSidebar: !settings.showSidebar }
          : { showInspector: !settings.showInspector },
      );
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [applyView, settings.showSidebar, settings.showInspector]);

  /**
   * **Shuffle again**, and Random chosen from another order: both are asking
   * for a shuffle they have not seen (ADR-0039 §11). What a seed selects is
   * the engine's business (§5).
   */
  const applyShuffle = useCallback(() => {
    setShuffleSeed(rollSeed);
    // A shuffle has no direction, and the menu writes it the one way it has.
    applyPlaceView({ sortKey: "random", sortDescending: false });
  }, [applyPlaceView]);

  const applySort = useCallback(
    (next: WireSort) => {
      if (next.key === "random" && placeView.sortKey !== "random") return applyShuffle();
      applyPlaceView({ sortKey: next.key, sortDescending: next.descending });
    },
    [applyShuffle, applyPlaceView, placeView.sortKey],
  );

  /** A facet was ticked: the place stands, the facets are the new ones. */
  const applyFacets = useCallback(
    (chosen: WireFacets) => {
      // Remembered even when the query is about to say it: the query's answer
      // arrives one round trip later, and a toggle that waited for it would
      // flick back for a frame.
      setTagRule(chosen.tagRule);
      void (async () => {
        const place = held.current.place;
        const outcome = await invoke({ type: "query:join", place, facets: chosen });
        if (outcome.ok) applyQuery(outcome.value, "control", place);
      })();
    },
    [applyQuery],
  );

  /**
   * A row was clicked — in the pane, or on a chip in the inspector.
   *
   * **It replaces every conjunct the bar does not own and leaves the ones it
   * does** (ADR-0035 §6). One rule for all three sections: a folder becomes the
   * new place and the filters stand; a chip that names a tag becomes the tag
   * facet and the rating and type filters stand; **All assets** carries the
   * empty query and so clears the place and nothing else.
   *
   * Two round trips for one click, both pure functions of a string. The
   * alternative is a renderer that knows which half of a query is which, which
   * is the thing this design exists to avoid.
   */
  const pickQuery = useCallback(
    (picked: string) => {
      void (async () => {
        const read = await invoke({ type: "query:split", query: picked });
        if (!read.ok) return applyQuery(picked);
        const merged = merge(heldFacets.current, read.value.facets);
        setTagRule(merged.tagRule);
        const joined = await invoke({
          type: "query:join",
          place: read.value.place,
          facets: merged,
        });
        if (joined.ok) applyQuery(joined.value, "control", read.value.place);
        else applyQuery(picked);
      })();
    },
    [applyQuery],
  );
  // The library's problem outranks the grid's: a library that failed to open
  // explains an empty grid, and showing both would say the same thing twice.
  // An action's own failure sits between them — it is the most recent thing the
  // user did, but it does not explain a library that never opened.
  const showing = problem ?? acted ?? paging.problem;

  // Subscribed for the wake, not for the value: the count is read straight off
  // the store below, and a revision counter is what makes "deselect one, select
  // another" register as a change at all.
  const selectionRevision = useSyncExternalStore(selection.subscribeRevision, selection.revision);
  const count = selection.size;
  const focused = selection.focused;
  /*
   * The inspector edits the **selection**, not the focused asset — it used to
   * take one id, and tagging five assets tagged one.
   *
   * Memoised on the revision because the array is what the inspector's read
   * effect depends on: `selected()` allocates a fresh one per call, and passing
   * that straight through would re-read the library on every unrelated render
   * in this window.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: the revision is the trigger
  const selected = useMemo(() => selection.selected(), [selection, selectionRevision]);
  /**
   * The one confirmation dialog in the window, and what it is asking about.
   *
   * Held here rather than inside the context menu because `Delete` on the
   * keyboard has to ask the same question the menu item asks, and the menu is
   * not on screen when it is pressed.
   */
  const [confirming, setConfirming] = useState<ConfirmRequest | undefined>();
  /**
   * The confirm dialog's optional second answer (ADR-0033).
   *
   * Here rather than in `ConfirmRequest`, because the request is built before
   * the box exists and read after it is ticked. It goes back to `false` with
   * every new request: an option carried over from the last dialog is an answer
   * nobody gave.
   */
  const [optionOn, setOptionOn] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the request is the trigger
  useEffect(() => setOptionOn(false), [confirming]);

  // Selecting something else is how a result stops being the current one — but
  // a result written *against* this selection is not stale, which is what an
  // action that clears the selection produces.
  useEffect(() => {
    setNote((current) =>
      current === undefined || current.at === selectionRevision ? current : undefined,
    );
    setActed(undefined);
  }, [selectionRevision]);

  // The end of cold start: not when the window opened, not when the engine
  // replied, but when there is a grid with rows in it (`ROADMAP.md` M3).
  useEffect(() => {
    if (paging.assets.length > 0) markFirstPaint();
  }, [paging.assets.length]);

  /**
   * `Ctrl+1..3` select the views (`UI_SPEC.md` §9, ADR-0018).
   *
   * On the window rather than on the grid, because a view is a property of the
   * window and the grid is not always what has focus — the search field and the
   * inspector both take it, and switching view from either is what a person
   * expects.
   *
   * Which is also why typing is checked for first: `Ctrl+1` means nothing in a
   * text field, but a bare digit does, and a guard that only looked at the
   * modifier would be one shortcut away from eating a keystroke.
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && isTyping(target)) return;
      const at = Number(event.key) - 1;
      const chosen = GRID_VIEWS[at];
      if (chosen === undefined) return;
      event.preventDefault();
      applyPlaceView({ gridView: chosen });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [applyPlaceView]);

  /**
   * Whether what is on screen is the Trash place.
   *
   * Decided by comparing against the query the **engine** sent for that row,
   * never by writing `is:trashed` here: the renderer assembles no RQL
   * (`UI_SPEC.md` §4.1), and a literal in this file would be a second, worse
   * copy of the grammar that nothing would keep in step.
   */
  const inTrash = useMemo(() => {
    const trash = sidebar?.places.find((place) => place.id === "trash");
    return trash !== undefined && trash.query === query;
  }, [sidebar, query]);

  /**
   * A file is open in the pane.
   *
   * One expression rather than two readings of the same two variables: the head
   * of the content column is hidden by exactly what puts the preview there, or
   * a state with `previewing` set and nothing focused would take the bar away
   * and leave the grid behind it.
   */
  const showingPreview = previewing && focused !== undefined;

  const noteResult = useCallback(
    (line: string) => {
      setActed(undefined);
      // Read from the store rather than from the subscribed value: the actions
      // clear the selection before saying what they did, so the revision that
      // matters is the one after that clear, and this render has not seen it.
      setNote({ line, at: selection.revision() });
    },
    [selection],
  );

  /**
   * Trashing, restoring, and deleting all take their assets out of the view.
   *
   * The same rule `applyQuery` follows, for the same reason: what was selected
   * is no longer on screen. Without it the status bar says "1 selected" over a
   * grid with nothing highlighted, the inspector goes on editing an asset that
   * is in the trash, and the roving ring has nowhere to return to.
   */
  const clearSelection = useCallback(() => selection.clear(), [selection]);
  const deselectLeft = useCallback(
    (ids: readonly string[]) => selection.deselect(ids),
    [selection],
  );
  const transferring = useTransfer({
    onNote: noteResult,
    onProblem: setActed,
    onLeft: deselectLeft,
  });
  const exportingFolder = useFolderExport({ onNote: noteResult, onProblem: setActed });
  // Not offered in a window onto another Roost (ADR-0080): the request is not
  // on the remote allowlist, so the item is absent rather than refused.
  const exportFolder = opened.summary.remote === undefined ? exportingFolder.start : undefined;
  // roost-props (temporary): Export file properties… (ADR-0081), where Export folder… is.
  const exportingProperties = useFolderPropertiesExport({
    onNote: noteResult,
    onProblem: setActed,
    folderExportRunning: exportingFolder.running !== undefined,
  });
  const exportProperties =
    opened.summary.remote === undefined ? exportingProperties.start : undefined;

  /**
   * Assets this window trashed, restored or deleted: their rows go, and the
   * rest stay where they are, ring and scroll position included. Emptying the
   * trash takes every row in view, so it lets the grid start again.
   */
  const leaveRows = useCallback(
    (ids?: readonly string[]) => {
      if (ids === undefined) return selection.reset();
      dropRows(ids);
      selection.leave(ids);
    },
    [selection, dropRows],
  );

  /**
   * The folder whose contents are on screen, if one is.
   *
   * Matched on the query the **engine** sent for that row, exactly as `inTrash`
   * is and never by writing `folder:` here: the renderer assembles no RQL
   * (`UI_SPEC.md` §4.1). A folder reached by typing its query into the search
   * field is the same folder by this test, which is right — what is on screen
   * is what the shortcut acts on.
   */
  const openFolder = useMemo(
    () => sidebar?.folders.find((folder) => folder.query === query),
    [sidebar, query],
  );

  /**
   * The folder a `Delete` is made inside, when one is on screen (ADR-0067).
   * Its subtree is in play when the grid draws it, which the filter bar's
   * split knows and no term here may be read for (`UI_SPEC.md` §4.1).
   */
  const trashFolder = useMemo((): TrashFolder | undefined => {
    if (openFolder === undefined) return undefined;
    const paths = new Map(sidebar?.folders.map((row) => [row.folder, row.path]));
    return {
      id: openFolder.folder,
      name: openFolder.name,
      subtree: split.subfolders === true,
      pathOf: (folder) => paths.get(folder),
    };
  }, [openFolder, sidebar, split.subfolders]);

  const trashing = useTrashActions({
    ids: selected,
    onNote: noteResult,
    onProblem: setActed,
    onConfirm: setConfirming,
    onGone: leaveRows,
    onLeaving,
    folder: trashFolder,
  });

  const reclaim = useReclaim({
    onNote: noteResult,
    onProblem: setActed,
    onConfirm: setConfirming,
  });

  /**
   * `Ctrl+Delete` takes the selection out of the folder being looked at
   * (`UI_SPEC.md` §9).
   *
   * **Not a delete of any kind.** A folder is a collection, so leaving one
   * changes nothing about the asset and nothing on disk — which is why this
   * asks for no confirmation while the bare `Delete` beside it does. The
   * keystroke pairs them because they are the two ways something stops being
   * here, and the modifier is the weaker one.
   *
   * It does nothing outside a folder, deliberately: there is no folder to name,
   * and guessing at one — the first the asset happens to be in — would be a
   * removal nobody asked for. The panel's chips are where a folder is named.
   */
  const removeFromOpenFolder = useMemo(() => {
    if (openFolder === undefined) return undefined;
    const folder = openFolder.folder;
    return (): void => {
      if (selected.length === 0) return;
      void invoke({ type: "asset:folderRemove", ids: selected, folder }).then((outcome) => {
        if (!outcome.ok) return setActed(outcome.problem);
        // The grid re-pages only when the library's counts move, and this moves
        // neither — the assets are still there and still live. Without the drop
        // they stay on screen in a folder they have just left, which is the
        // status bar and the grid saying different things. Found in a real
        // window on 2026-09-07. The ring goes to the neighbour, as a trash's does.
        // The same order the trash actions keep: what was acted on has left
        // the view, so the selection goes before the line that reports it.
        leaveRows(selected);
        noteResult(`Removed ${assets(selected.length)} from ${openFolder.name}`);
      });
    };
  }, [openFolder, selected, noteResult, leaveRows]);

  // The key, and the menu's *Remove from* row beside it (ADR-0067 §3.4).
  useEffect(() => {
    if (removeFromOpenFolder === undefined) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Delete" || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && isTyping(target)) return;
      if (selected.length === 0) return;
      event.preventDefault();
      removeFromOpenFolder();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [removeFromOpenFolder, selected]);

  /**
   * The row the three columns sit in, which is what carries their widths.
   *
   * Handed to each resizer so that a drag writes one custom property here
   * rather than re-rendering everything below it (`PaneResizer`).
   */
  const workspace = useRef<HTMLDivElement>(null);

  /** Which folder branches are open. Held here so a new one can be revealed. */
  const expansion = useExpansion();
  const reveal = expansion.reveal;

  /** The folder being named, if one is (ADR-0033). */
  const [naming, setNaming] = useState<FolderDialogProps["what"] | undefined>();

  /** Whether About is on screen (ADR-0038 §5.1). */
  const [about, setAbout] = useState(false);
  const [renamingLibrary, setRenamingLibrary] = useState(false);
  // Held here rather than read from `opened.summary`, which this view does not
  // replace: the dialog's answer is the summary, and this is the one fact the
  // window draws from it (ADR-0071 §3.3).
  const [hasPassword, setHasPassword] = useState(opened.summary.hasPassword);
  const [passwordChange, setPasswordChange] = useState<PasswordChange | undefined>();
  const [shareOpen, setShareOpen] = useState(false);

  const newFolder = useCallback((parent: SidebarFolderRow | null) => {
    setNaming({
      kind: "create",
      parent: parent === null ? null : parent.folder,
      under: parent === null ? null : parent.path,
    });
  }, []);

  const renameFolder = useCallback((folder: SidebarFolderRow) => {
    setNaming({ kind: "rename", folder: folder.folder, name: folder.name });
  }, []);

  /**
   * Deleting a folder, and the one question that goes with it (ADR-0033).
   *
   * The count in the body is the row's own, which is the **subtree** count
   * whatever *Show subfolder contents* says (ADR-0036 §3.3) and so the number
   * of assets the ticked box would move. Taking it from the row rather than
   * asking the engine keeps the dialog instant.
   */
  const deleteFolder = useCallback(
    async (folder: SidebarFolderRow) => {
      const held = folder.count ?? 0;
      let { trashed, spared } = { trashed: 0, spared: 0 };
      if (held > 0) {
        const preview = await invoke({ type: "folder:deletePreview", folder: folder.folder });
        if (!preview.ok) return setActed(preview.problem);
        ({ trashed, spared } = preview.value);
      }
      const shared =
        spared === 1
          ? "1 more is also in another folder, and stays there."
          : `${counted(spared)} more are also in other folders, and stay there.`;
      setConfirming({
        title: `Delete ${folder.name}?`,
        body:
          trashed + spared === 0
            ? "The folder goes. Nothing else changes."
            : trashed === 0
              ? `The folder goes, and its subfolders with it. ${spared === 1 ? "The 1 asset in it is also in another folder, and stays there." : `All ${counted(spared)} assets in it are also in other folders, and stay there.`}`
              : `The folder goes, and its subfolders with it. The ${assets(held)} in it stay in the library unless you say otherwise below.`,
        confirmLabel: "Delete folder",
        ...(trashed === 0
          ? {}
          : {
              option: {
                label: `Also move ${assets(trashed)} to the trash`,
                ...(spared > 0 && { note: shared }),
              },
            }),
        run: (trashContents) => {
          void invoke({ type: "folder:delete", folder: folder.folder, trashContents }).then(
            (outcome) => {
              if (!outcome.ok) return setActed(outcome.problem);
              // The query on screen names a folder that no longer exists, so
              // the grid would go on showing rows nothing can ask for again.
              if (query === folder.query) applyQuery("");
              noteResult(
                deletedFolderLine(folder.name, outcome.value.trashed, outcome.value.spared),
              );
            },
          );
        },
      });
    },
    [query, applyQuery, noteResult],
  );

  /**
   * Assets dropped on a folder row (`UI_SPEC.md` §4.3).
   *
   * **Whether this is a move is decided here**, not in the pane: a folder is a
   * collection rather than a location, so there is nothing to move *out of*
   * unless a folder is on screen. Dropping from `All assets` or from a search
   * adds; dropping from inside a folder moves, because that is what the gesture
   * means to the hand that made it. `Ctrl` forces the add, as it does in a file
   * manager.
   *
   * Two requests rather than one, and deliberately in this order: the add is
   * what was asked for, and a failure between them leaves the assets in both
   * folders — visible, harmless, and undone by dragging again. The reverse
   * order could lose them from both.
   */
  const dropOnFolder = useCallback(
    (folder: SidebarFolderRow, ids: readonly string[], copy: boolean) => {
      const from = copy || openFolder === undefined ? undefined : openFolder;
      if (from?.folder === folder.folder) return;

      void (async () => {
        const added = await invoke({ type: "asset:folderAdd", ids, folder: folder.folder });
        if (!added.ok) return setActed(added.problem);
        if (from === undefined) {
          noteResult(`Added ${assets(ids.length)} to ${folder.name}`);
          return;
        }
        const removed = await invoke({
          type: "asset:folderRemove",
          ids,
          folder: from.folder,
        });
        if (!removed.ok) return setActed(removed.problem);
        // They have left the view they were dragged out of, so the same
        // targeted drop `Ctrl+Delete` needs applies here (`paging.drop`) —
        // unless the view is the whole subtree and they went deeper into it,
        // onto one of the tiles it draws (ADR-0043 §3, amended 2026-10-01).
        const stayed = split.subfolders === true && folder.path.startsWith(`${from.path}/`);
        if (stayed) clearSelection();
        else leaveRows(ids);
        noteResult(`Moved ${assets(ids.length)} from ${from.name} to ${folder.name}`);
      })();
    },
    [openFolder, split.subfolders, leaveRows, clearSelection, noteResult],
  );

  /** A folder dropped on another, or on the heading (`null` is the top level). */
  const moveFolder = useCallback((folder: number, parent: number | null) => {
    void invoke({ type: "folder:move", folder, parent }).then((outcome) => {
      // The refusal that matters is a cycle, and it has to be seen: the pane
      // offered the drop, so a silent no reads as a gesture that did nothing.
      if (!outcome.ok) setActed(outcome.problem);
    });
  }, []);

  /**
   * Where a folder's subfolders' assets begin, with *Show subfolder contents*
   * on (ADR-0059). The engine pages the folder's own first and says where the
   * rest start; this only words it, and keeps one object per place so the grid
   * does not lay out again for a label it already drew.
   */
  const beneath = paging.beneath;
  const divider = useMemo(
    () =>
      beneath === null || beneath.first === null
        ? undefined
        : { before: beneath.first, label: `In subfolders · ${counted(beneath.count)}` },
    [beneath],
  );

  /**
   * The folders a typed search finds by name (ADR-0057), or `null` where the
   * query is not one a folder can answer.
   *
   * Asked again when the tree changes as well as the query, so a folder renamed
   * or made while a search is on screen is found or dropped by it. The engine
   * reads the query; the window only holds the answer.
   */
  const [found, setFound] = useState<ReadonlySet<number> | null>(null);
  useEffect(() => {
    let current = true;
    // The whole library is no search, and not asking keeps opening a library
    // to the requests it made before (`assets:page` last).
    if (!placeView.showFolders || sidebar === undefined || query === "") {
      setFound(null);
      return;
    }
    void invoke({ type: "folder:find", query }).then((outcome) => {
      if (current) setFound(outcome.ok && outcome.value !== null ? new Set(outcome.value) : null);
    });
    return () => {
      current = false;
    };
  }, [placeView.showFolders, sidebar, query]);

  /**
   * The folders drawn in the grid, and everything one can do (ADR-0043).
   *
   * Two sources. **The folder on screen**, whose children are drawn whether or
   * not *Show subfolder contents* is ticked (ADR-0043 §3, amended 2026-10-01):
   * a tile is a way in, not a result, so it offers no asset twice. `openFolder`
   * matches the query the *engine* wrote for a row, so a query narrowed by a
   * rating is nobody's row and draws no tiles, which is right: a subfolder
   * does not have five stars. And **a typed search**, whose folders are drawn
   * with where they are, because names repeat (ADR-0057).
   *
   * The rows cost nothing to find. The window holds the whole tree for the
   * pane, and it arrives depth-first, so the children of the folder on screen
   * are a slice of it and a search's folders keep the tree's order.
   */
  const folderTiles = useMemo<FolderTiles | undefined>(() => {
    if (!placeView.showFolders) return undefined;
    const tree = sidebar?.folders ?? NO_FOLDERS;
    const rows =
      openFolder !== undefined
        ? childrenOf(tree, openFolder.folder)
        : found !== null
          ? tree.filter((row) => found.has(row.folder))
          : [];
    if (rows.length === 0) return undefined;
    return {
      rows,
      located: openFolder === undefined,
      onOpen: (row) => pickQuery(row.query),
      onNewFolder: newFolder,
      onRename: renameFolder,
      onMoveFolder: moveFolder,
      onDelete: deleteFolder,
      onExport: exportFolder,
      onExportProperties: exportProperties, // roost-props (temporary): ADR-0081.
      onDropAssets: dropOnFolder,
    };
  }, [
    placeView.showFolders,
    openFolder,
    found,
    sidebar,
    pickQuery,
    newFolder,
    renameFolder,
    moveFolder,
    deleteFolder,
    exportFolder,
    exportProperties, // roost-props (temporary): ADR-0081.
    dropOnFolder,
  ]);

  /**
   * Up one folder (`UI_SPEC.md` §9, ADR-0043 §8).
   *
   * The tiles only descend, and the tree that used to be the only way back can
   * now be hidden (ADR-0028 §6) — so without this there is a folder somebody
   * can reach and not leave. From a top-level folder it goes to **All assets**,
   * which is what is above every folder here: `pickQuery("")` clears the place
   * and leaves the filter bar's chips standing, exactly as that row does.
   */
  const goUp = useCallback(() => {
    if (openFolder === undefined) return;
    pickQuery(parentOf(sidebar?.folders ?? NO_FOLDERS, openFolder.folder)?.query ?? "");
  }, [openFolder, sidebar, pickQuery]);

  /**
   * Back and forward (ADR-0044).
   *
   * The index moves before the query does, so the split that follows names the
   * place already being stood on and records nothing. What is applied is the
   * **place** through `pickQuery` — so travelling keeps the filter bar's chips
   * standing, which is the same thing clicking a folder does and the reason
   * those two cannot drift apart.
   */
  const journey = useCallback(
    (delta: number) => {
      const next = travel(trail, delta);
      if (next === undefined) return;
      setTrail(next);
      pickQuery(next.entries[next.at] ?? "");
    },
    [trail, pickQuery],
  );

  /**
   * The four navigation keys (`UI_SPEC.md` §9, ADR-0044 §6).
   *
   * `Backspace` is **back**, which is the user's own reading and Explorer's:
   * there `Backspace` is history and `Alt+↑` is hierarchy. It takes the typing
   * guard because in a field it deletes a character; the `Alt` chords take it
   * for the reason `Ctrl+Delete` does, which is that a shortcut listening on
   * the window hears everything typed into one.
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey) return;
      const back = event.key === "Backspace" || (event.altKey && event.key === "ArrowLeft");
      const forward = event.altKey && event.key === "ArrowRight";
      const up = event.altKey && event.key === "ArrowUp";
      if (!back && !forward && !up) return;
      const target = event.target;
      if (target instanceof HTMLElement && isTyping(target)) return;
      event.preventDefault();
      // On the tags page Back leaves it for the grid, which was not left
      // anywhere a trail would remember (ADR-0061); forward and up have
      // nowhere to go from a page that is not a place.
      if (tagsPage) {
        if (back) setTagsPage(false);
        return;
      }
      if (up) goUp();
      else journey(back ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goUp, journey, tagsPage]);

  /**
   * `Ctrl+C` puts the files on the clipboard: **Copy file**, the menu's first
   * copy row, because copying the file is what a file manager's `Ctrl+C` does
   * and what somebody pasting into one expects (ADR-0034).
   *
   * Over the preview it copies the asset on screen, as the menu there does.
   * Two things are left to the browser: a key pressed while typing, and a key
   * pressed over **text somebody has selected** — a name or a note in the
   * inspector is text first, and taking the key from it would make the one
   * thing `Ctrl+C` always does stop working in the one place it is asked to.
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "c") return;
      const target = event.target;
      if (target instanceof HTMLElement && isTyping(target)) return;
      if (window.getSelection()?.isCollapsed === false) return;
      const ids = showingPreview && focused !== undefined ? [focused] : selected;
      if (ids.length === 0) return;
      event.preventDefault();
      void invoke({ type: "asset:copyFiles", ids }).then((outcome) => {
        if (!outcome.ok) return setActed(outcome.problem);
        noteResult(copiedLine(outcome.value));
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focused, noteResult, selected, showingPreview]);

  /**
   * A drag from the grid, going out of the window as files where it can
   * (ADR-0034 §4).
   *
   * Decided here rather than in the grid because this is where both halves of
   * the rule are held: what a copy costs in this library, and each asset's
   * size. Where a copy is free the drag always goes out. Where it is not, it
   * goes out up to {@link DRAG_OUT_BUDGET} and stays inside the window past it,
   * and the status bar says why. Otherwise a drag that can no longer reach
   * Dolphin would look broken rather than deliberate. A library that hands out
   * its own files copies nothing, so there a drag is as free as a clone
   * (ADR-0034 §8).
   *
   * The ids are remembered until main answers, which it does when the drag
   * ends, because a drop back onto a folder in this window carries only files.
   */
  const assetsNow = useRef(paging.assets);
  assetsNow.current = paging.assets;
  // A ref, so `dragOut` stays one function for every cell it is handed to.
  const byName = useRef(settings.handOutByName);
  byName.current = settings.handOutByName;
  const dragOut = useCallback(
    (ids: readonly string[]): boolean => {
      const sizes = ids.map((id) => assetsNow.current.find((asset) => asset.id === id)?.size);
      const verdict = dragGoesOut(byName.current ? handoff.current : "free", sizes);
      if (!verdict.out) {
        noteResult(
          verdict.bytes === null
            ? "Dragging within Roost only — the size of some of these is not known yet"
            : `Dragging within Roost only — ${bytes(verdict.bytes)} would be copied before the drag could start. Copy file (Ctrl+C) hands them over instead`,
        );
        return false;
      }
      dragOutStarted(ids);
      void invoke({ type: "asset:dragOut", ids }).then((outcome) => {
        dragOutEnded();
        if (!outcome.ok) return setActed(outcome.problem);
        if (outcome.value === 0) {
          noteResult("Nothing could be dragged — those files are not on this machine");
        }
      });
      return true;
    },
    [noteResult],
  );

  /** The Eagle library the survey dialog is open on, if it is (ADR-0032). */
  const [eagle, setEagle] = useState<string | undefined>();

  /**
   * `Delete` on the selection (`UI_SPEC.md` §9).
   *
   * Trash outside the Trash place, delete permanently inside it — the same two
   * meanings the context menu offers, through the same hook, so the shortcut
   * cannot skip a confirmation the menu asks for.
   *
   * On the window rather than on the grid, because the preview and the
   * inspector are both places a person may be looking at the selection from.
   * Typing is checked for first: `Delete` in a text field deletes a character.
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Delete" || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && isTyping(target)) return;
      // The tags page's `Delete` is about tags (ADR-0061).
      if (tagsPage) return;
      if (selected.length === 0) return;
      event.preventDefault();
      if (inTrash) trashing.deletePermanently();
      else trashing.trash();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inTrash, selected, trashing, tagsPage]);

  // An import changes the counts, the sidebar, and what the grid holds, so it
  // is the one thing in the window that has to reset the paging as well.
  const importing = useImport(onImported, landing?.folder ?? null);
  const startImport = importing.start;
  const importRunning = importing.running;
  const adoptImport = importing.adopt;
  const ignoreDuplicates = importing.ignoreDuplicates;

  /**
   * The place holding what the last import found already here (ADR-0075
   * §3.1). The engine writes its query; the window only compares the place
   * with it, as it does for Recent, so a facet ticked over it is still it.
   */
  const foundQuery = sidebar?.found;
  const inFound = foundQuery !== undefined && placeOnScreen === foundQuery;

  /**
   * The asset a name in the duplicates dialog asked for, until it arrives in
   * the grid and is selected (ADR-0075 §3.2).
   *
   * `stale` is the listing that was on screen when the query was changing
   * under it: that render still holds the previous place's rows, and its
   * `done` would end the wait before the place had answered.
   */
  const [pick, setPick] = useState<
    { readonly id: string; readonly stale: readonly AssetCard[] | undefined } | undefined
  >();
  const pickPages = useRef(0);

  /** *Show them*, or a name in the dialog: the place, and that asset in it. */
  const showFound = useCallback(
    (id?: string) => {
      if (foundQuery === undefined) return;
      ignoreDuplicates();
      const moving = query !== foundQuery;
      if (moving) applyQuery(foundQuery, "control", foundQuery);
      pickPages.current = 0;
      setPick(id === undefined ? undefined : { id, stale: moving ? paging.assets : undefined });
    },
    [foundQuery, query, applyQuery, ignoreDuplicates, paging.assets],
  );

  useEffect(() => {
    if (pick === undefined) return;
    if (!inFound) return setPick(undefined);
    if (pick.stale === paging.assets) return;
    if (paging.assets.some((card) => card.id === pick.id)) {
      // The ring follows the selection, and the grid scrolls to a ring that
      // moved, so the asset comes into view with the inspector on it.
      selection.click(pick.id);
      return setPick(undefined);
    }
    // Paged towards, within reason: the place's order is the view menu's, and
    // an asset beyond a few thousand is left to be scrolled to.
    if (paging.done || pickPages.current >= MAX_PICK_PAGES) return setPick(undefined);
    if (!paging.loading) {
      pickPages.current += 1;
      paging.more();
    }
  }, [pick, inFound, paging.assets, paging.done, paging.loading, paging.more, selection]);

  /**
   * Where each card in that place is filed, asked for as its page arrives and
   * in no other place (ADR-0075 §3.5). Thrown away whenever the library
   * changes, because filing one is a change and its line would be stale.
   */
  const [whereabouts, setWhereabouts] = useState<ReadonlyMap<string, readonly string[]>>(
    () => new Map(),
  );
  const askedWhere = useRef(new Set<string>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: `revision` is the trigger
  useEffect(() => {
    askedWhere.current = new Set();
    setWhereabouts(new Map());
  }, [inFound, revision]);
  useEffect(() => {
    if (!inFound) return;
    const asked = askedWhere.current;
    const missing = paging.assets.map((card) => card.id).filter((id) => !asked.has(id));
    if (missing.length === 0) return;
    for (const id of missing) asked.add(id);
    let current = true;
    void (async () => {
      const outcome = await invoke({ type: "assets:whereabouts", ids: missing });
      // Not on the remote allowlist (ADR-0075 §4): a window on another
      // machine draws the place without the lines rather than a problem.
      if (!current || !outcome.ok || askedWhere.current !== asked) return;
      setWhereabouts((held) => {
        const next = new Map(held);
        for (const one of outcome.value) next.set(one.id, one.paths);
        return next;
      });
    })();
    return () => {
      current = false;
      // An answer that will not be applied must be asked for again.
      for (const id of missing) asked.delete(id);
    };
  }, [inFound, paging.assets]);

  /**
   * The band across the top of the grid: the place's title in `is:found`
   * (ADR-0075 §3.5), where the search field's `is:found` is true but is not a
   * sentence, and otherwise where a folder's subfolders begin (ADR-0059).
   */
  const firstFound = inFound ? paging.assets[0]?.id : undefined;
  const band = useMemo(
    () =>
      firstFound === undefined
        ? divider
        : {
            before: firstFound,
            label:
              matches === undefined
                ? "Already in this library"
                : `Already in this library · ${counted(matches)}`,
          },
    [firstFound, divider, matches],
  );

  /**
   * The two import doors, which differ only in the chooser main opens.
   *
   * Asking which was meant *before* the dialog is what makes the folder case
   * work at all: a chooser given both `openFile` and `openDirectory` is drawn
   * as a file chooser everywhere, so a folder had to be selected from its
   * parent — the one view that does not show its contents.
   */
  const chooseAndImport = useCallback(
    (what: ImportSubject) => {
      if (importRunning) return;
      void (async () => {
        const chosen = await invoke({ type: "dialog:chooseImport", what });
        if (chosen.ok && chosen.value !== null) startImport(chosen.value);
      })();
    },
    [importRunning, startImport],
  );

  /**
   * **Import from Eagle…** (ADR-0032): choose a library, then look at it.
   *
   * Two steps, and the chooser is the first because the survey has nothing to
   * survey without a path. The dialog that follows selects nothing — the import
   * brings everything — so it exists to say what is about to happen, including
   * what will not come across.
   */
  const chooseEagle = useCallback(() => {
    if (importRunning) return;
    void (async () => {
      const chosen = await invoke({ type: "dialog:chooseEagle" });
      if (chosen.ok && chosen.value !== null) setEagle(chosen.value);
    })();
  }, [importRunning]);

  /**
   * `Ctrl+I` and `Ctrl+Shift+I` (`UI_SPEC.md` §10).
   *
   * Not guarded on whether something is being typed into, unlike `Ctrl+1..3`:
   * that guard exists because a bare digit is a character, and `Ctrl+I` is not
   * one — it does nothing in a plain input, so importing from the search field
   * is a shortcut working rather than a keystroke being eaten.
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "i") return;
      event.preventDefault();
      chooseAndImport(event.shiftKey ? "folders" : "files");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chooseAndImport]);

  /**
   * Steps the preview through the loaded list.
   *
   * `selection.click` rather than `selection.focus`, because stepping **changes
   * the selection** (`UI_SPEC.md` §7): in `roost-old` it did not, and a note
   * could be written onto the wrong asset while the preview showed another.
   */
  /**
   * The New file dialog, and what it opens with (ADR-0026 §4).
   *
   * A dialog rather than a pane: naming the file is the question, and a form
   * that asks it is a smaller thing than an editor — which the window
   * deliberately does not have, because an external one is enough.
   */
  const [newFile, setNewFile] = useState<
    | {
        readonly name: string;
        readonly text: string;
        /**
         * Where it goes, read when the dialog opens (ADR-0037 §2.3): the grid
         * behind a dialog cannot change, but a reply can outlive the place.
         */
        readonly folder: SidebarFolderRow | undefined;
        /** Open it in the pane, in Edit, once made: New Markdown file (ADR-0070). */
        readonly edit: boolean;
      }
    | undefined
  >();
  /** The text file the pane opens straight into Edit, once (ADR-0070 §3.2). */
  const [editOnOpen, setEditOnOpen] = useState<string | undefined>();
  const landingNow = useRef(landing);
  landingNow.current = landing;

  /** Opens the dialog with `name` in its field, in the folder on screen. */
  const composeNamed = useCallback(
    (name: string, text = "", edit = false) =>
      setNewFile({ name, text, folder: landingNow.current, edit }),
    [],
  );
  /** Opens the dialog empty, which is what every door but one wants. */
  const composeFile = useCallback(() => composeNamed(""), [composeNamed]);

  /**
   * Paste (ADR-0026 §5), which is four gestures wearing one name.
   *
   * Main reads the clipboard — the renderer has no ambient authority
   * (invariant 11) — and answers with what it found. Only two of the four
   * import: text opens a draft instead, because a paragraph on the clipboard is
   * something to put in a file rather than a file, and **a link does nothing at
   * all**, because invariant 7 permits one network operation and it is not one
   * a `Ctrl+V` may trigger.
   */
  /**
   * A drop, offered to the open video before it is offered to the import.
   *
   * **The rule is what is open, not where the pointer is.** A subtitle dropped
   * while a film is on screen is for that film — the window cannot know what a
   * drag holds until it lands (Chromium reports no filename during a drag), so
   * a target that lit up only over the video would be an affordance that
   * appears after the decision is made. The overlay says what will happen
   * instead.
   *
   * The engine decides what counts as a subtitle and hands back the paths it
   * declined, which then go to the import they were always going to. Nothing is
   * dropped on the floor, and the renderer never learns an extension list that
   * belongs to `@roost/media`.
   */
  const dropped = useCallback(
    (paths: readonly string[]) => {
      const film = showingPreview ? focused : undefined;
      if (!captionable(paging.assets, film) || film === undefined) {
        importing.start(paths);
        return;
      }

      void (async () => {
        const outcome = await invoke({ type: "asset:addSubtitle", id: film, paths });
        if (!outcome.ok) return setActed(outcome.problem);

        const { attached, ignored } = outcome.value;
        if (attached > 0) {
          noteResult(attached === 1 ? "Subtitle attached" : `${attached} subtitles attached`);
        }
        if (ignored.length > 0) importing.start(ignored);
      })();
    },
    [showingPreview, focused, paging.assets, importing, noteResult],
  );

  const paste = useCallback(() => {
    void (async () => {
      const outcome = await invoke({
        type: "clipboard:paste",
        take: "copy",
        folder: landingNow.current?.folder ?? null,
      });
      if (!outcome.ok) return setActed(outcome.problem);

      const pasted = outcome.value;
      if (pasted.kind === "imported") {
        onImported();
        // An import in every way the window can see (main ran `import:paths`),
        // so it says so as one: the line that stays, and the dialog when it
        // met files already here (ADR-0075 §3.3). A transient note here was a
        // dead end — it named nothing and went with the next click.
        return adoptImport(pasted.report);
      }
      // Words on the clipboard are something to put in a file rather than a
      // file, so they arrive as the new file's contents and still want a name.
      if (pasted.kind === "text") return composeNamed("", pasted.text);
      if (pasted.kind === "url") {
        return noteResult("Pasting never fetches a link — import it deliberately instead");
      }
      return noteResult("Nothing on the clipboard");
    })();
  }, [noteResult, onImported, composeNamed, adoptImport]);

  /**
   * Opening an asset — from `Enter`, or from a double-click.
   *
   * **A file Roost cannot draw goes straight to the application that owns it**
   * (`UI_SPEC.md` §6). Opening a preview that can only offer "Open externally"
   * is a pane in the way of the thing the gesture meant, and the kind travels
   * on the card so the decision costs no round trip.
   */
  const openAsset = useCallback(
    (id: string) => {
      if (!drawable(paging.assets, id)) {
        // Refused for a library on another machine (ADR-0074 §3.6), and said.
        void invoke({ type: "asset:openExternally", id }).then((outcome) => {
          if (!outcome.ok) setActed(outcome.problem);
        });
        return;
      }
      setPreviewing(true);
    },
    [paging.assets],
  );

  /*
   * Where the open asset sits in the loaded list, for the head's two arrows.
   *
   * Only while the preview is open, because this walks the page and the grid
   * re-renders on every scroll — and while the grid is what is on screen, there
   * is nothing to draw the answer on.
   */
  const stepAt = showingPreview ? paging.assets.findIndex((asset) => asset.id === focused) : -1;

  const step = useCallback(
    (delta: -1 | 1) => {
      const order = paging.assets.map((asset) => asset.id);
      const at = focused === undefined ? -1 : order.indexOf(focused);
      const next = order[at + delta];
      // Stops at the ends rather than wrapping. A wrap here is a jump of
      // thousands of rows, which is not what an arrow key means anywhere else.
      if (next !== undefined) selection.click(next);
    },
    [paging.assets, focused, selection],
  );

  /*
   * One menu, drawn in whichever head is on screen (ADR-0028 §6).
   *
   * An element rather than a component, because it is the *same* menu in two
   * places and not two of them: an instance per head would be two open states
   * to keep apart and, being a different element, would close and reopen when
   * the sidebar it sits in goes away.
   */
  const appMenu = (
    <AppMenu
      sidebar={settings.showSidebar}
      inspector={settings.showInspector}
      onSidebar={(on) => applyView({ showSidebar: on })}
      onInspector={(on) => applyView({ showInspector: on })}
      byName={settings.handOutByName}
      onByName={(on) => applyView({ handOutByName: on })}
      onCloseLibrary={onClose}
      onRenameLibrary={() => setRenamingLibrary(true)}
      hasPassword={hasPassword}
      onPassword={setPasswordChange}
      onShare={() => setShareOpen(true)}
      onReclaim={reclaim}
      onAbout={() => setAbout(true)}
      onQuit={() => {
        void invoke({ type: "app:quit" });
      }}
      remote={opened.summary.remote !== undefined}
    />
  );

  return (
    <div className="app app-library">
      <div
        className="workspace"
        ref={workspace}
        /*
          The two widths are custom properties on the row rather than a `style`
          on each pane, so that a drag can write one without going through
          React — an event per pixel through `setState` would re-render the
          grid's tree for a number it does not read (`PaneResizer`).

          The cast is React's missing index signature for custom properties,
          not a claim about the values: both keys are literals here and both
          values are strings.
        */
        style={
          {
            "--sidebar-width": `${settings.sidebarWidth}px`,
            "--inspector-width": `${settings.inspectorWidth}px`,
          } as React.CSSProperties
        }
      >
        {/*
          The sidebar runs to the top of the window and carries its own head,
          rather than starting under a toolbar that spans everything
          (`UI_SPEC.md` §1). The library's name belongs to the library, which is
          what this column is; the search field belongs to the grid, which is
          what the middle column is.

          Both side panes come and go from the `☰` and from `F9` / `F4`
          (ADR-0028 §6). The column is not merely narrowed: a collapsed pane is
          not drawn at all, which is what lets the flex row above size itself
          from what is present rather than from a template naming three.
        */}
        {settings.showSidebar && (
          <div className="pane-sidebar">
            <header className="bar bar-sidebar">
              {appMenu}
              <h1 className="bar-title">{opened.summary.name}</h1>
              {/* A library on another machine says which (ADR-0074 §3.2): some
                  gestures cost a download here that they do not cost there. */}
              {opened.summary.remote !== undefined && (
                <span className="bar-remote">on {opened.summary.remote}</span>
              )}
            </header>
            {/* Clicking a row replaces where the query looks and leaves the
                bar's three filters standing (ADR-0035 §6), and the search field
                shows the result — one source of truth for what is on screen,
                and it is a string the user can read and edit. */}
            {sidebar !== undefined && (
              <Sidebar
                sidebar={sidebar}
                query={query}
                onPick={pickQuery}
                expansion={expansion}
                onNewFolder={newFolder}
                onRenameFolder={renameFolder}
                onDeleteFolder={deleteFolder}
                onExportFolder={exportFolder}
                // roost-props (temporary): ADR-0081.
                onExportFolderProperties={exportProperties}
                onDropAssets={dropOnFolder}
                onMoveFolder={moveFolder}
                onEmptyTrash={trashing.emptyTrash}
                tagsOpen={tagsPage}
                tagCount={sidebar.tags.length}
                onOpenTags={openTags}
              />
            )}
          </div>
        )}
        {settings.showSidebar && (
          <PaneResizer
            pane="Sidebar"
            token="--sidebar-width"
            side="before"
            width={settings.sidebarWidth}
            min={SIDEBAR.min}
            max={SIDEBAR.max}
            fallback={SIDEBAR.fallback}
            surface={workspace}
            onCommit={(next) => applyView({ sidebarWidth: next })}
          />
        )}

        <div className="pane-content">
          {tagsPage && (
            <TagsPage
              generation={revision}
              lead={
                <>
                  {!settings.showSidebar && appMenu}
                  <NavButtons
                    canBack
                    canForward={false}
                    canUp={false}
                    onBack={() => setTagsPage(false)}
                    onForward={() => {}}
                    onUp={() => {}}
                  />
                </>
              }
              onShowAssets={(tagQuery) => applyQuery(tagQuery)}
              onConfirm={setConfirming}
              onNote={noteResult}
              onProblem={setActed}
            />
          )}
          {/*
            Not while a file is open. Every control in this head is the grid's —
            the search field, the view menu, the import — and the grid is not on
            screen; the preview brings its own head, with the file's name and
            the way out. A bar of controls for something you cannot see is one
            more thing to read past (`UI_SPEC.md` §7).
          */}
          {!tagsPage && !showingPreview && (
            <>
              <header className="bar">
                {/* The `☰` moves here while the sidebar is away, because it is
                    drawn at the head of the sidebar and hiding that column
                    would otherwise hide the only way to bring it back
                    (ADR-0028 §6). The library's name does not come with it: it
                    belongs to the column that is gone, and the window's title
                    bar already carries it. */}
                {!settings.showSidebar && appMenu}
                {/* In front of the field, because the field is the address bar
                    — a file manager's order, and its corner (ADR-0044). */}
                <NavButtons
                  canBack={canTravel(trail, -1)}
                  canForward={canTravel(trail, 1)}
                  canUp={openFolder !== undefined}
                  onBack={() => journey(-1)}
                  onForward={() => journey(1)}
                  onUp={goUp}
                />
                {/* The field is edited directly and the bar is derived from it, so
                  typing goes to `applyQuery` and every row and chip goes through
                  `pickQuery`, which keeps the filters standing (ADR-0035 §6).

                  It is the one caller that says where the apply came from: the
                  field applies on an idle, so a query typed at speed arrives
                  several times and is one trip, not four (ADR-0044 §3). */}
                <SearchField
                  query={query}
                  onApply={(next) => applyQuery(next, "field")}
                  matches={matches}
                />
                <div className="bar-actions">
                  <ViewMenu
                    view={view}
                    proportional={proportional}
                    zoom={zoom}
                    sort={sort ?? DEFAULT_ORDER}
                    onView={(next) => applyPlaceView({ gridView: next })}
                    onProportional={(next) => applyPlaceView({ matchImageProportions: next })}
                    onZoom={(steps) =>
                      applyPlaceView({
                        // The whole map, since a write replaces it: the other
                        // views' zooms, and any a newer build left, ride along.
                        gridZooms: {
                          ...placeView.gridZooms,
                          [view]: steps === 0 ? ZOOMS[view].initial : zoomBy(view, zoom, steps),
                        },
                      })
                    }
                    onSort={applySort}
                    onShuffle={applyShuffle}
                    showFolders={placeView.showFolders}
                    onShowFolders={(on) => applyPlaceView({ showFolders: on })}
                  />
                  <AddMenu
                    busy={importing.running}
                    onNewFile={composeFile}
                    onNewTextDocument={() => composeNamed(".txt")}
                    onNewMarkdown={() => composeNamed(".md", "", true)}
                    onImportFiles={() => chooseAndImport("files")}
                    onImportFolder={() => chooseAndImport("folders")}
                    onImportEagle={chooseEagle}
                    onNewFolder={() => newFolder(landing ?? null)}
                    remote={opened.summary.remote !== undefined}
                  />
                </div>
              </header>
              {/* A row of its own under the toolbar, and always drawn (ADR-0035
                §3.6): with the pane's rating and tag sections gone, this is the
                only thing on screen that can say a filter is on. */}
              <FilterBar
                facets={facets}
                representable={split.representable}
                tags={sidebar?.tags ?? NO_TAGS}
                ratings={sidebar?.ratings ?? NO_TAGS}
                types={sidebar?.types ?? NO_TYPES}
                scope={scope}
                onScopeWanted={setScopeWanted}
                onChange={applyFacets}
                // The query wins where it says anything, and the library's
                // setting stands in where it does not (ADR-0036).
                subfolders={split.subfolders ?? settings.showSubfolderContents}
                onSubfolders={applySubfolders}
              />
            </>
          )}

          {tagsPage ? null : showingPreview ? (
            /* Over the asset on screen, not over the selection: "export…" while
             looking at one picture cannot sensibly mean the other eleven. */
            <AssetContextMenu
              ids={[focused]}
              inTrash={inTrash}
              folder={trashFolder}
              onRemoveFromFolder={removeFromOpenFolder}
              onNote={noteResult}
              onProblem={setActed}
              onConfirm={setConfirming}
              onGone={leaveRows}
              onLeaving={onLeaving}
              onPosterPinned={paging.pinPoster}
              picture={isPicture(paging.assets, focused)}
              chosenThumbnail={anyChosen(paging.assets, [focused])}
            >
              <PreviewPane
                id={focused}
                generation={revision}
                hasPrevious={stepAt > 0}
                hasNext={stepAt >= 0 && stepAt + 1 < paging.assets.length}
                onClose={() => {
                  setPreviewing(false);
                  // Once: the same file opened again later opens to be read.
                  setEditOnOpen(undefined);
                }}
                onStep={(delta) => {
                  setEditOnOpen(undefined);
                  step(delta);
                }}
                editOnOpen={editOnOpen}
                fitVideo={settings.fitVideoToWindow}
                onFitVideo={applyFitVideo}
                // The head's handle, while the inspector that is otherwise the
                // handle is hidden (ADR-0034 §7).
                {...(settings.showInspector ? {} : { onDragOut: dragOut })}
                // The third head the `☰` can be drawn in, and the reason it is
                // a prop: with the sidebar hidden the preview's bar is the
                // only one on screen, so without this the menu — and the way
                // to bring the sidebar back — is nowhere (ADR-0028 §6).
                {...(settings.showSidebar ? {} : { menu: appMenu })}
              />
            </AssetContextMenu>
          ) : paging.assets.length === 0 && paging.done && folderTiles === undefined ? (
            /* The menu over nothing belongs here most of all: an empty library is
             exactly where somebody wants to paste or make a file.

             Not where the folder on screen has subfolders: it holds nothing of
             its own, and its folders are what a person came to open. Until
             2026-09-25 a folder of folders said "Nothing matches this query"
             and drew none of them — found drawing the covers of just such a
             folder. */
            <AssetContextMenu
              ids={[]}
              inTrash={inTrash}
              folder={trashFolder}
              onRemoveFromFolder={removeFromOpenFolder}
              onNote={noteResult}
              onProblem={setActed}
              onConfirm={setConfirming}
              onGone={leaveRows}
              onLeaving={onLeaving}
              onPaste={paste}
              onNewFile={composeFile}
            >
              <p className="grid-empty">
                {query === ""
                  ? EMPTY_LIBRARY
                  : inTrash
                    ? EMPTY_TRASH
                    : query === foundQuery
                      ? NOTHING_FOUND
                      : NOTHING_MATCHED}
              </p>
            </AssetContextMenu>
          ) : (
            <AssetContextMenu
              ids={selected}
              inTrash={inTrash}
              folder={trashFolder}
              onRemoveFromFolder={removeFromOpenFolder}
              onNote={noteResult}
              onProblem={setActed}
              onConfirm={setConfirming}
              onGone={leaveRows}
              onLeaving={onLeaving}
              onPaste={paste}
              onNewFile={composeFile}
              onOpenHere={(id) => {
                selection.click(id);
                setPreviewing(true);
              }}
              drawable={selected.length === 1 && drawable(paging.assets, selected[0] ?? "")}
              picture={selected.length === 1 && isPicture(paging.assets, selected[0])}
              {...(root === undefined ? {} : { libraryRoot: root })}
              onTransfer={transferring.start}
              transferring={transferring.running !== undefined}
              chosenThumbnail={anyChosen(paging.assets, selected)}
            >
              <Grid
                assets={paging.assets}
                onOnScreen={tellOnScreen}
                view={view}
                proportional={proportional}
                target={zoom}
                selection={selection}
                onMore={paging.more}
                onOpen={openAsset}
                loading={!paging.done}
                onDragOut={dragOut}
                {...(folderTiles === undefined ? {} : { folders: folderTiles })}
                divider={band}
                scroll={gridScroll}
                place={query}
                {...(inFound ? { whereabouts } : {})}
              />
            </AssetContextMenu>
          )}
        </div>

        {/* The sidebar's rows are the two vocabularies the panel edits with —
            the window already holds every tag with its count and every folder
            with its id, so neither the suggestion nor the folder menu costs a
            request.

            Unmounted rather than hidden when it is off: it fetches a detail or
            a summary for whatever is selected, and a panel nobody can see has
            no business asking the engine about every click in the grid. */}
        {/* Not beside the tags page either: there is no selection for it to show. */}
        {settings.showInspector && !tagsPage && (
          <>
            <PaneResizer
              pane="Inspector"
              token="--inspector-width"
              side="after"
              width={settings.inspectorWidth}
              min={INSPECTOR.min}
              max={INSPECTOR.max}
              fallback={INSPECTOR.fallback}
              surface={workspace}
              onCommit={(next) => applyView({ inspectorWidth: next })}
            />
            <Inspector
              ids={selected}
              generation={revision}
              vocabulary={sidebar?.tags ?? NO_TAGS}
              folders={sidebar?.folders ?? NO_FOLDERS}
              onRenamed={paging.rename}
              onPick={pickQuery}
              onConfirm={setConfirming}
              onDragOut={dragOut}
            />
          </>
        )}
      </div>

      {/* Mounted only while it is open, so the contents a paste handed it are
          the state it starts with rather than something to synchronise. */}
      {newFile !== undefined && (
        <NewFileDialog
          initialName={newFile.name}
          initialText={newFile.text}
          folder={newFile.folder}
          onClose={() => setNewFile(undefined)}
          onProblem={setActed}
          onCreated={(id, name) => {
            setNewFile(undefined);
            onImported();
            // Selected rather than merely made: the file a person just made is
            // what they are looking at, and the inspector is where they would
            // tag it.
            selection.click(id);
            // A Markdown file made from Add is one somebody is about to write
            // in, so it opens in the pane, in Edit (ADR-0070 §3.2).
            if (newFile.edit) {
              setEditOnOpen(id);
              setPreviewing(true);
            }
            // Always made, in version 2: an id is minted rather than derived
            // from the bytes, so a second empty file is a second asset rather
            // than the first one handed back (ADR-0046).
            noteResult(
              newFile.folder === undefined
                ? `Made ${name}`
                : `Made ${name} in ${newFile.folder.name}`,
            );
          }}
        />
      )}

      <DropZone
        onDrop={dropped}
        captioning={showingPreview && captionable(paging.assets, focused)}
      />

      <footer className="status">
        {/* One text node, so what the status bar says is one readable string
            rather than four fragments a screen reader has to reassemble. */}
        {/* `assets` counts every row, trashed ones included, so the live total
            is the difference — the same number the empty query answers with,
            without a round trip and without a flash of "counting…". */}
        <span>
          {summaryLine(query === "" ? opened.stats.assets - opened.stats.trashed : matches, count)}
        </span>
        {note !== undefined && (
          <span className="status-note" aria-live="polite">
            {note.line}
          </span>
        )}
        <ImportStatus importing={importing} />
        <TransferStatus transferring={transferring} />
        <FolderExportStatus exporting={exportingFolder} />
        {/* roost-props (temporary): ADR-0081. */}
        <FolderPropertiesExportStatus exporting={exportingProperties} />
        <DeriveStatus status={derives.status} />
        {/* Quiet and permanent for as long as it is true: another build holds
            meaning this one cannot show, and only the person can act on it. */}
        <JournalNotice notice={opened.summary.journal} />
        {opened.summary.remote === undefined ? (
          <span className="path">{opened.summary.root}</span>
        ) : (
          <span className="path" data-reconnecting={connection === "reconnecting" || undefined}>
            {connection === "reconnecting"
              ? `Reconnecting to ${opened.summary.remote}…`
              : `On ${opened.summary.remote}`}
          </span>
        )}
      </footer>
      {showing !== undefined && <Problem problem={showing} />}
      <ConfirmDialog
        open={confirming !== undefined}
        title={confirming?.title ?? ""}
        body={confirming?.body ?? ""}
        confirmLabel={confirming?.confirmLabel ?? ""}
        {...(confirming?.option === undefined
          ? {}
          : {
              option: {
                label: confirming.option.label,
                note: confirming.option.note,
                checked: optionOn,
                onChange: setOptionOn,
              },
            })}
        onConfirm={() => {
          confirming?.run(optionOn);
          setConfirming(undefined);
        }}
        onCancel={() => {
          confirming?.onCancel?.();
          setConfirming(undefined);
        }}
      />

      {/* Mounted only while it is open, so the name it starts with is the state
          it starts with rather than something to synchronise. */}
      {naming !== undefined && (
        <FolderDialog
          what={naming}
          onClose={() => setNaming(undefined)}
          onDone={(folder, name) => {
            setNaming(undefined);
            if (naming.kind === "create") {
              // A subfolder made inside a closed branch would be invisible, and
              // a dialog that appears to do nothing is the bug this avoids.
              if (naming.parent !== null) reveal(naming.parent);
              reveal(folder);
            }
            // Renaming reveals nothing. It used to reveal the folder it had
            // just renamed, which sprang the branch open under a gesture that
            // was about the name — seen in a real window on 2026-09-07.
            noteResult(naming.kind === "create" ? `Created ${name}` : `Renamed to ${name}`);
          }}
        />
      )}
      {/* Mounted only while it is open: it asks main which build this is, and
          that question is worth asking again rather than caching for a window
          that may outlive an update. */}
      {about && <AboutDialog onClose={() => setAbout(false)} />}
      {/* Every window redraws its head from `library:renamed`, this one too, so
          all the answer has to do here is say so. */}
      {transferring.asking !== undefined && (
        <PasswordPrompt
          name={transferring.asking.target.name}
          wrong={transferring.asking.wrong}
          busy={transferring.running !== undefined}
          onSubmit={transferring.unlock}
          onCancel={transferring.dismiss}
        />
      )}
      {shareOpen && (
        <ShareDialog
          onClose={() => setShareOpen(false)}
          onSetPassword={() => {
            setShareOpen(false);
            setPasswordChange("set");
          }}
        />
      )}
      {passwordChange !== undefined && (
        <PasswordDialog
          change={passwordChange}
          onClose={() => setPasswordChange(undefined)}
          onChanged={(summary) => {
            setPasswordChange(undefined);
            setHasPassword(summary.hasPassword);
            noteResult(
              passwordChange === "remove"
                ? "Removed the password"
                : passwordChange === "set"
                  ? "Set a password on the library"
                  : "Changed the password",
            );
          }}
        />
      )}
      {renamingLibrary && (
        <RenameLibraryDialog
          current={opened.summary.name}
          onClose={() => setRenamingLibrary(false)}
          onRenamed={(summary) => {
            setRenamingLibrary(false);
            noteResult(`Renamed the library to ${summary.name}`);
          }}
        />
      )}
      {/*
        The question a finished import raises (ADR-0037 §3). It names the folder
        the window is showing *now* rather than the one the run was given: the
        offer is about where these files should also be, and that is wherever
        the person answering is looking.
      */}
      {importing.duplicates !== undefined && (
        <DuplicatesDialog
          question={importing.duplicates}
          {...(openFolder === undefined
            ? {}
            : { folder: { id: openFolder.folder, name: openFolder.name } })}
          onIgnore={importing.ignoreDuplicates}
          onShow={showFound}
          onFile={(folder) => {
            void importing.fileDuplicates(folder).then((filed) => {
              if (filed === undefined) return;
              if (filed.expired) return noteResult("That import's list is no longer held");
              noteResult(
                folder === null
                  ? `Added ${assets(filed.filed)} to their folders`
                  : `Added ${assets(filed.filed)} to ${openFolder?.name ?? "the folder"}`,
              );
            });
          }}
        />
      )}
      {/*
        Mounted only while it is open, so the survey it fetches is fetched once
        per opening rather than kept in step with a prop.
      */}
      {eagle !== undefined && (
        <EagleDialog
          path={eagle}
          onCancel={() => setEagle(undefined)}
          onImport={() => {
            setEagle(undefined);
            importing.startEagle(eagle);
          }}
        />
      )}
    </div>
  );
}
