/**
 * What an import found already here, and the way to it, checked against a
 * **running window** (ADR-0075).
 *
 *   node scripts/check-found.mjs
 *
 * The component tests show what the dialog sends and what a card draws from a
 * fake engine. They cannot show the part between processes: that the engine
 * fills the set `is:found` reads when a real run finishes, that a page of it
 * comes back through the real compiler, and that a card's line is the folder
 * the index holds. So the directory the library was built from is **dropped**
 * on the grid again (`check-import.mjs` drives the same door), and every file
 * in it is already here.
 *
 * **It builds its own library** in a temporary directory and deletes it again.
 */
import { join } from "node:path";
import { ledger } from "./lib/checks.mjs";
import { foldersInto, imageLibrary, scratch } from "./lib/fixtures.mjs";
import { launch } from "./lib/window.mjs";

const { dir, dispose } = await scratch("check-found");
const root = await imageLibrary(dir, { count: 3 });
// The newest asset, first in the grid, in two folders; the other two in none.
await foldersInto(root, [
  { name: "Design" },
  { name: "Icons", parent: "Design", assets: 1 },
  { name: "Bali", assets: 1 },
]);

const window = await launch({ library: root });
const { cdp } = window;
const { check, section, report } = ledger();

async function drop(path) {
  const grid = await cdp.box(".grid");
  for (const type of ["dragEnter", "dragOver", "drop"]) {
    await cdp.send("Input.dispatchDragEvent", {
      type,
      x: grid.x,
      y: grid.y,
      data: { items: [], files: [path], dragOperationsMask: 1 },
    });
  }
}

const pressDialog = (label) =>
  cdp.evaluate(`
    [...document.querySelectorAll(".dialog button")]
      .find((button) => button.textContent === ${JSON.stringify(label)})
      ?.click()`);

const dialogTitle = "document.querySelector('.dialog-title')?.textContent ?? null";
const searchText = "document.querySelector('input[type=search]')?.value ?? null";

try {
  await cdp.settle("document.querySelectorAll('.cell').length", (n) => n === 3);

  section("Dropping what is already here");
  await drop(join(dir, "pictures"));
  const title = await cdp.settle(dialogTitle, (text) => text !== null, { attempts: 200 });
  check("the dialog says how many", title === "3 files were already in this library", title);
  // `ROOST_SHOTS=<dir>` keeps a picture of the dialog and of the place.
  if (process.env.ROOST_SHOTS) {
    await cdp.screenshot(join(process.env.ROOST_SHOTS, "found-dialog.png"));
  }
  const names = await cdp.evaluate(
    "[...document.querySelectorAll('.duplicate-name')].map((b) => b.textContent).sort().join(' ')",
  );
  check("every name is a button", names === "shot-0.png shot-1.png shot-2.png", names);

  section("Show them");
  await pressDialog("Show them");
  await cdp.settle("document.querySelector('.dialog') === null", Boolean);
  const band = await cdp.settle(
    "document.querySelector('.grid-divider')?.textContent ?? null",
    (text) => text?.includes("·"),
  );
  check("the place is titled, with its count", band === "Already in this library · 3", band);
  const query = await cdp.evaluate(searchText);
  check("and it is the engine's query", query === "is:found", query);
  const lines = await cdp.settle(
    "[...document.querySelectorAll('.cell-located')].map((l) => l.textContent).sort().join(' | ')",
    (text) => text.split(" | ").length === 3,
  );
  check(
    "each card once, saying where it is",
    lines === "Bali + 1 more | No folder | No folder",
    lines,
  );
  const tooltip = await cdp.evaluate(
    "[...document.querySelectorAll('.cell-located')].find((l) => l.textContent.includes('more'))?.title ?? null",
  );
  check("its tooltip names every folder", tooltip === "Bali\nDesign/Icons", tooltip);
  if (process.env.ROOST_SHOTS) {
    await cdp.screenshot(join(process.env.ROOST_SHOTS, "found-place.png"));
  }

  section("Back");
  await cdp.keyboard.press("Backspace");
  const back = await cdp.settle(searchText, (text) => text !== "is:found");
  check("Back leaves it, as any place", back === "", back);
  const gone = await cdp.settle(
    "document.querySelectorAll('.cell-located').length",
    (n) => n === 0,
  );
  check("and the lines go with it", gone === 0);

  section("The status bar, and a name");
  await cdp.evaluate(`
    [...document.querySelectorAll("footer.status button")]
      .find((button) => button.textContent === "3 already here")
      ?.click()`);
  const again = await cdp.settle(dialogTitle, (text) => text !== null);
  check("N already here asks again", again === "3 files were already in this library", again);
  await cdp.evaluate(`
    [...document.querySelectorAll(".duplicate-name")]
      .find((button) => button.textContent === "shot-0.png")
      ?.click()`);
  const picked = await cdp.settle(
    "document.querySelector('.cell[aria-selected=true]')?.getAttribute('aria-label') ?? null",
    (text) => text !== null,
  );
  // The library holds it by its name without the extension; the dialog says
  // what the incoming file was called.
  check("a name opens the place with its asset selected", picked === "shot-0", picked);
  const inspected = await cdp.settle(
    "document.querySelector('.inspector .inspector-name, .inspector input')?.value ?? document.querySelector('.inspector h2')?.textContent ?? null",
    (text) => text !== null && text !== "",
  );
  check("and the inspector shows it", String(inspected).startsWith("shot-0"), inspected);
} catch (error) {
  console.error(error);
  console.error(window.noise().slice(-4000));
  process.exitCode = 2;
} finally {
  await window.close();
  await dispose();
  report();
}
