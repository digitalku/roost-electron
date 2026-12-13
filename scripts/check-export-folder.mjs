/**
 * Export folder…, checked against a **running window** (ADR-0080).
 *
 * The item in a folder row's menu and in a folder tile's, and what the engine
 * writes when a window asks: the folder as a directory, a subfolder as a
 * directory in it, an asset in both copied into both, the trash left behind,
 * a second export beside the first rather than into it, and `export:progress`
 * reaching the window and ending at the total.
 *
 *   node scripts/check-export-folder.mjs
 *
 * **The directory chooser is not driven**: it is the desktop's own dialog,
 * which CDP cannot answer, so the export is asked for over the window's bridge
 * with the destination the dialog would have returned, and the status line it
 * leaves is the component tests' (`App.test.tsx`, `FolderExport.test.ts`).
 *
 * **It builds its own library** in a temporary directory and deletes it again.
 */
import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { addToFolder, createFolder, Library, trashAssets } from "@roost/library";
import { ledger } from "./lib/checks.mjs";
import { imageLibrary, scratch } from "./lib/fixtures.mjs";
import { launch } from "./lib/window.mjs";

const { dir, dispose } = await scratch("check-export-folder");
const root = await imageLibrary(dir, { count: 4 });
{
  const library = await Library.open(root);
  const ids = library.db.repo.allIds().sort();
  const bali = await createFolder(library, "Bali", null);
  const beach = await createFolder(library, "Beach", bali);
  await addToFolder(library, [ids[0], ids[1], ids[2]], bali);
  // In Bali and in Beach both, so it is copied into both directories.
  await addToFolder(library, [ids[0], ids[3]], beach);
  await trashAssets(library, [ids[2]]);
  await library.close();
}

const window = await launch({ library: root });
const { cdp } = window;
const { check, section, report } = ledger();

const menuItems = () =>
  cdp.settle(
    "[...document.querySelectorAll('[role=menuitem]')].map((i) => i.textContent)",
    (list) => Array.isArray(list) && list.length > 0,
  );

const closeMenu = async () => {
  await cdp.keyboard.press("Escape");
  await cdp.settle("document.querySelector('[role=menu]') === null", Boolean);
};

/** The box of the first element matching `selector` whose text is `text`. */
const boxOf = (selector, text) =>
  cdp.settle(
    `(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find((node) => node.textContent.includes(${JSON.stringify(text)}));
      if (el === undefined) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`,
    (box) => box !== null,
  );

/** Every file and directory under `top`, relative to it, directories with a `/`. */
const listing = async (top) =>
  (await readdir(top, { recursive: true, withFileTypes: true }))
    .map((entry) => {
      const path = relative(top, join(entry.parentPath, entry.name));
      return entry.isDirectory() ? `${path}/` : path;
    })
    .sort();

try {
  // One of the four is in the trash, which All assets does not draw.
  await cdp.settle("document.querySelectorAll('.cell').length", (n) => n === 3);

  section("Where it is offered");
  const row = await boxOf(".sidebar-row", "Bali");
  await cdp.mouse.click(row.x, row.y, { button: "right" });
  const rowItems = await menuItems();
  check("a folder row's menu has Export folder…", rowItems.includes("Export folder…"), rowItems);
  await closeMenu();

  await cdp.mouse.click(row.x, row.y);
  const tile = await boxOf(".cell-folder", "Beach");
  await cdp.mouse.click(tile.x, tile.y, { button: "right" });
  const tileItems = await menuItems();
  check("so does a folder tile's", tileItems.includes("Export folder…"), tileItems);
  await closeMenu();

  section("What it writes");
  const folders = await cdp.evaluate(
    "window.roost.invoke({ type: 'library:sidebar' }).then((r) => r.value.folders)",
  );
  const bali = folders.find((f) => f.name === "Bali")?.folder;
  const destination = join(dir, "exports");
  await cdp.evaluate(`(() => {
    window.__exportEvents = [];
    window.roost.onEvent((event) => {
      if (event.type === "export:progress") window.__exportEvents.push(event);
    });
  })()`);
  const first = await cdp.evaluate(
    `window.roost.invoke(${JSON.stringify({ type: "folder:export", folder: bali, destination })})`,
  );
  check(
    "four copies, two directories, the trash left behind",
    first?.ok &&
      first.value.exported === 4 &&
      first.value.folders === 2 &&
      first.value.directory === "Bali",
    JSON.stringify(first),
  );
  const tree = await listing(destination);
  // The ids are random, so which picture lands where is not fixed; the shape
  // is: two in Bali, two in Beach, and one name in both.
  const inBali = tree.filter((p) => /^Bali\/[^/]+\.png$/.test(p)).map((p) => p.slice(5));
  const inBeach = tree.filter((p) => p.startsWith("Bali/Beach/") && p.endsWith(".png"));
  const shared = inBeach.filter((p) => inBali.includes(p.slice("Bali/Beach/".length)));
  check(
    "the folder a directory, its subfolder a directory in it, a shared asset in both",
    tree.includes("Bali/") &&
      tree.includes("Bali/Beach/") &&
      tree.length === 6 &&
      inBali.length === 2 &&
      inBeach.length === 2 &&
      shared.length === 1,
    tree,
  );
  const events = await cdp.evaluate("window.__exportEvents");
  check(
    "export:progress reaches the window and ends at the total",
    events.length > 0 && events.at(-1).done === 4 && events.at(-1).total === 4,
    JSON.stringify(events.at(-1)),
  );

  const second = await cdp.evaluate(
    `window.roost.invoke(${JSON.stringify({ type: "folder:export", folder: bali, destination })})`,
  );
  check(
    "a second export goes beside the first, never into it",
    second?.ok && second.value.directory === "Bali (2)" && second.value.renamed === 0,
    JSON.stringify(second?.value?.directory),
  );
} catch (error) {
  console.error(error);
  console.error(window.noise().slice(-4000));
  process.exitCode = 2;
} finally {
  await window.close();
  await dispose();
  report();
}
