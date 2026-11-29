/**
 * A window opening a library another window shares, asserted against **two
 * running windows** (ADR-0074).
 *
 *     node scripts/check-remote-window.mjs
 *
 * Window A opens a library and shares it, as `check-remote.mjs` does. Window B,
 * with a profile and a state directory of its own, finds it from the picker,
 * is asked for its password, and opens it: its pictures arriving over the
 * network, the host beside the name, a tag and a view written from B landing
 * in the library A holds, an event from A reaching B, Copy file and Export
 * downloading, the owner's items absent from B's ☰, the recent row, and B sent
 * back to the picker when A stops sharing.
 *
 * **It builds its own library, profiles and state directories**, and deletes
 * them again; nothing of yours is paired or remembered.
 */
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Library } from "@roost/library";
import { ledger } from "./lib/checks.mjs";
import { imageLibrary, scratch } from "./lib/fixtures.mjs";
import { freePort, launch } from "./lib/window.mjs";

const PASSWORD = "kata-sandi-7474";

const click = async (cdp, selector, text) => {
  const found = await cdp.settle(
    `(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find((node) => ${text === undefined ? "true" : `node.textContent.trim() === ${JSON.stringify(text)}`});
      if (el === undefined || el.disabled) return null;
      const box = el.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    })()`,
    (at) => at !== null,
  );
  if (found === null) throw new Error(`no ${selector} saying ${text}`);
  await cdp.mouse.click(found.x, found.y);
};

const typeInto = async (cdp, id, text) => {
  await cdp.settle(`document.querySelector("#${id}") !== null`, (seen) => seen === true);
  await cdp.evaluate(`document.querySelector("#${id}").focus()`);
  await cdp.send("Input.insertText", { text });
};

const invoke = (cdp, request) => cdp.evaluate(`window.roost.invoke(${JSON.stringify(request)})`);

const journal = async (root) => {
  const months = await readdir(join(root, "journal"));
  return (
    await Promise.all(months.map((month) => readFile(join(root, "journal", month), "utf8")))
  ).join("");
};

const { dir, dispose } = await scratch("check-remote-window");
const root = await imageLibrary(dir, { count: 3, size: 64, name: "rumah" });
{
  const library = await Library.open(root);
  await library.changePassword(undefined, PASSWORD);
  await library.close();
}
const port = await freePort();
const address = `127.0.0.1:${port}`;
const a = await launch({
  open: false,
  env: { ROOST_REMOTE_PORT: String(port), XDG_STATE_HOME: join(dir, "state-a") },
});
const b = await launch({
  open: false,
  profile: join(dir, "profile-b"),
  env: { ROOST_REMOTE_PORT: String(await freePort()), XDG_STATE_HOME: join(dir, "state-b") },
});
const { check, section, report } = ledger();

try {
  section("window A shares its library");
  const opened = await invoke(a.cdp, { type: "library:open", path: root, password: PASSWORD });
  if (opened?.ok !== true) throw new Error(`A could not open: ${JSON.stringify(opened)}`);
  const shared = await invoke(a.cdp, { type: "remote:share", on: true });
  check("A listens", shared?.ok === true && shared.value.listening === true, shared);

  section("window B finds it from the picker");
  await click(b.cdp, "button", "Connect to a Roost on this network…");
  await typeInto(b.cdp, "connect-address", address);
  await click(b.cdp, "button", "Connect");
  const asked = await b.cdp.settle(
    `document.querySelector(".dialog-title")?.textContent ?? null`,
    (title) => typeof title === "string",
    { attempts: 100 },
  );
  check("B is asked for the library's password", asked === "rumah has a password", asked);
  await typeInto(b.cdp, "library-password", "salah");
  await click(b.cdp, "button", "Open");
  const wrong = await b.cdp.settle(
    `document.querySelector(".dialog-problem")?.textContent ?? null`,
    (text) => typeof text === "string",
  );
  check("a wrong one is refused, and said", wrong === "That is not the password.", wrong);
  await typeInto(b.cdp, "library-password", PASSWORD);
  await click(b.cdp, "button", "Open");
  const title = await b.cdp.settle(
    `document.querySelector(".bar-title")?.textContent ?? null`,
    (name) => name === "rumah",
    { attempts: 100 },
  );
  check("B opens rumah", title === "rumah", title);
  const host = await b.cdp.evaluate(`document.querySelector(".bar-remote")?.textContent ?? null`);
  check("the head says which machine", host === `on ${address}`, host);
  const status = await b.cdp.evaluate(
    `[...document.querySelectorAll(".status .path")].map((node) => node.textContent).join("")`,
  );
  check("the status bar says so too", status === `On ${address}`, status);
  const drawn = await b.cdp.settle(
    `[...document.querySelectorAll(".grid img")].filter((img) => img.complete && img.naturalWidth > 0).length`,
    (count) => typeof count === "number" && count >= 3,
    { attempts: 150 },
  );
  check("its pictures arrive over the network through roost://", drawn >= 3, drawn);

  section("what B writes lands in the library A holds");
  const page = await invoke(b.cdp, {
    type: "assets:page",
    query: "",
    limit: 10,
    after: null,
    sort: null,
  });
  const ids = page?.ok ? page.value.assets.map((card) => card.id) : [];
  check("B pages the three", ids.length === 3, ids);
  const tagged = await invoke(b.cdp, { type: "asset:tagAdd", ids: [ids[0]], tags: ["dari-b"] });
  check("a tag from B is answered", tagged?.ok === true, tagged);
  check("and is in the journal", (await journal(root)).includes('"dari-b"'));
  const viewed = await invoke(b.cdp, { type: "settings:write", fitVideoToWindow: true });
  check("a view from B is answered", viewed?.ok === true, viewed);
  const settings = await readFile(join(root, "settings.json"), "utf8").catch(() => "");
  check(
    "and is written to the library's settings.json",
    /"fitVideoToWindow":\s*true/.test(settings),
    settings,
  );

  section("what A does reaches B");
  await b.cdp.evaluate(
    `window.__heard = []; window.roost.onEvent((event) => window.__heard.push(event?.type));`,
  );
  await invoke(a.cdp, { type: "asset:tagAdd", ids: [ids[1]], tags: ["dari-a"] });
  const heard = await b.cdp.settle(
    `window.__heard.includes("library:changed")`,
    (yes) => yes === true,
    { attempts: 100 },
  );
  check("B hears library:changed", heard === true);

  section("handing a file out downloads it");
  const copied = await invoke(b.cdp, { type: "asset:copyFiles", ids: [ids[0]] });
  check("Copy file hands one file to the clipboard", copied?.ok && copied.value === 1, copied);
  const handoffs = (await readdir(tmpdir())).filter((name) => name.startsWith("roost-remote-"));
  check("into a handoff directory of B's own", handoffs.length > 0, handoffs);
  const destination = join(dir, "exported");
  const exported = await invoke(b.cdp, { type: "assets:export", ids, destination });
  check("Export downloads all three", exported?.ok && exported.value.exported === 3, exported);
  const files = await readdir(destination).catch(() => []);
  check(
    "under the names the library shows",
    files.length === 3 && files.every((f) => f.endsWith(".png")),
    files,
  );
  const cost = await invoke(b.cdp, { type: "handoff:cost" });
  check("a copy is never free from another machine", cost?.ok && cost.value === "copies", cost);

  section("what is the owner's");
  const refused = await invoke(b.cdp, { type: "library:rename", name: "lain" });
  check(
    "renaming it is refused",
    refused?.ok === false && refused.problem.code === "not_allowed_remotely",
    refused,
  );
  const revealed = await invoke(b.cdp, { type: "asset:reveal", id: ids[0] });
  check(
    "a path on the other machine is refused here",
    revealed?.ok === false && revealed.problem.code === "not_allowed_remotely",
    revealed,
  );
  // Clicked again if the first click landed before the window would take it:
  // seen once in five runs, the menu never opening.
  let items = [];
  for (let attempt = 0; attempt < 3 && !items.includes("Close library"); attempt += 1) {
    await click(b.cdp, ".app-menu-trigger");
    items = await b.cdp
      .settle(
        `[...document.querySelectorAll('[role="menuitem"]')].map((node) => node.textContent.trim())`,
        (list) => Array.isArray(list) && list.includes("Close library"),
        { attempts: 30 },
      )
      .catch(() => []);
  }
  check(
    "B's ☰ has no Rename, password or Share",
    !items.some((item) => /Rename library|password|Share on this network/.test(item)),
    items,
  );

  section("the recent row");
  await click(b.cdp, '[role="menuitem"]', "Close library");
  const row = await b.cdp.settle(
    `document.querySelector(".recent-path")?.textContent ?? null`,
    (text) => typeof text === "string",
  );
  check("the picker lists it by its machine", row === `On ${address}`, row);
  await click(b.cdp, 'button[aria-label="Open rumah"]');
  const again = await b.cdp.settle(
    `document.querySelector(".bar-title")?.textContent ?? document.querySelector(".dialog-title")?.textContent ?? null`,
    (text) => typeof text === "string",
    { attempts: 100 },
  );
  if (again === "rumah has a password") {
    // No keyring in this session, so the token was not kept (ADR-0074 §3.2).
    check("with no keyring here the password is asked again", true);
    await typeInto(b.cdp, "library-password", PASSWORD);
    await click(b.cdp, "button", "Open");
    await b.cdp.settle(`document.querySelector(".bar-title")?.textContent`, (n) => n === "rumah");
  } else {
    check("it opens again with the token the keyring kept", again === "rumah", again);
  }

  section("A stops sharing");
  await invoke(a.cdp, { type: "library:close" });
  const lost = await b.cdp.settle(
    `document.querySelector(".lost-notice")?.textContent ?? null`,
    (text) => typeof text === "string",
    { attempts: 100 },
  );
  check("B is back at the picker, saying why", lost.includes("no longer open"), lost);

  section("nothing printed that should not be");
  check("no process printed the password", ![a, b].some((w) => w.noise().includes(PASSWORD)));
} catch (error) {
  console.error(error);
  console.error("A:", a.noise().slice(-3000));
  console.error("B:", b.noise().slice(-3000));
  process.exitCode = 2;
} finally {
  await b.close();
  await a.close();
  await dispose();
  report();
}
