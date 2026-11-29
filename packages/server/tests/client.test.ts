import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Event } from "@roost/contract";
import {
  isRemoteKey,
  LibrarySharing,
  normaliseAddress,
  RemoteClient,
  RemoteLibraries,
  remoteKey,
  type StreamEnd,
  type TokenSeal,
} from "@roost/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * A window's side of `REMOTE.md` (ADR-0074), against the real server on
 * loopback. The server's host echoes requests and serves one picture, as in
 * `sharing.test.ts`; what is under test is the client between them.
 */

let dir: string;
let root: string;
let sharing: LibrarySharing;
let bytesAsked: string[];
let origin: string;

const LIBRARY_ID = "7b2e9c41-5d3a-4f86-9e10-c4a8b6d2f053";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "roost-client-"));
  root = join(dir, "pribadi.roost");
  await mkdir(root);
  await writeFile(
    join(root, "library.json"),
    JSON.stringify({
      roost_library_version: 3,
      id: LIBRARY_ID,
      name: "pribadi",
      created_at: 1767225600,
      password: { kdf: "scrypt", hash: "a".repeat(64) },
    }),
  );
  bytesAsked = [];
  sharing = new LibrarySharing(
    {
      build: "test",
      answer: async (request) =>
        request.type === "asset:detail"
          ? { ok: false, problem: { code: "unknown_asset", message: "no such asset", detail: {} } }
          : { ok: true, value: { echoed: request.type } },
      bytes: async (request) => {
        bytesAsked.push(`${request.url} ${request.headers.get("range") ?? ""}`);
        return new Response("PICTURE", { status: 200, headers: { "content-type": "image/webp" } });
      },
      checkPassword: async (password) => password === "secret",
      receive: async () => ({ ok: true, value: { id: "a1b2c3d4e5f6", duplicateOf: null } }),
    },
    { stateDir: join(dir, "state"), port: 0, now: () => 1_800_000_000 },
  );
  await sharing.follow({ root, id: LIBRARY_ID, name: "pribadi", hasPassword: true });
  const status = await sharing.share(true);
  origin = `http://127.0.0.1:${status.port}`;
});

afterEach(async () => {
  await sharing.stop();
  await rm(dir, { recursive: true, force: true });
});

async function client(token: string | null = null): Promise<RemoteClient> {
  const connected = await RemoteClient.connect(origin, token);
  if (!connected.ok) throw new Error(connected.problem.message);
  return connected.value;
}

async function paired(): Promise<RemoteClient> {
  const remote = await client();
  const token = await remote.pair("secret", "ideapad");
  expect(token.ok).toBe(true);
  return remote;
}

describe("an address", () => {
  it("is made into an origin with the default port, and refused when it is not one", () => {
    expect(normaliseAddress("192.168.1.20")).toBe("http://192.168.1.20:7387");
    expect(normaliseAddress(" http://192.168.1.20:8000/ ")).toBe("http://192.168.1.20:8000");
    expect(normaliseAddress("nas.local")).toBe("http://nas.local:7387");
    expect(normaliseAddress("[fd7a:115c:a1e0::1]")).toBe("http://[fd7a:115c:a1e0::1]:7387");
    expect(normaliseAddress("192.168.1.20:80")).toBe("http://192.168.1.20:80");
    expect(normaliseAddress("https://192.168.1.20")).toBeUndefined();
    expect(normaliseAddress("http://192.168.1.20/library")).toBeUndefined();
    expect(normaliseAddress("http://me:pw@192.168.1.20")).toBeUndefined();
    expect(normaliseAddress("")).toBeUndefined();
  });

  it("is connected to only when every address its name has is on a local network", async () => {
    const internet = await RemoteClient.connect("http://example.test:7387", null, {
      resolve: async () => ["192.168.1.20", "93.184.216.34"],
    });
    expect(internet).toMatchObject({ ok: false, problem: { code: "not_a_local_address" } });

    const home = await RemoteClient.connect("http://nas.test:7387", null, {
      resolve: async () => ["192.168.1.20"],
    });
    expect(home.ok).toBe(true);

    const nowhere = await RemoteClient.connect("http://nowhere.test:7387", null, {
      resolve: async () => {
        throw new Error("ENOTFOUND");
      },
    });
    expect(nowhere).toMatchObject({ ok: false, problem: { code: "remote_unreachable" } });
  });

  it("says unreachable, rather than throwing, when nothing listens there", async () => {
    await sharing.stop();
    const remote = await client();
    expect(await remote.hello()).toMatchObject({
      ok: false,
      problem: { code: "remote_unreachable" },
    });
  });
});

describe("pairing and requests", () => {
  it("reads hello, pairs under the password, and refuses a wrong one", async () => {
    const remote = await client();
    expect(await remote.hello()).toEqual({
      ok: true,
      value: { api: 1, build: "test", library: { id: LIBRARY_ID, name: "pribadi" }, upload: true },
    });
    expect(await remote.pair("wrong", "ideapad")).toMatchObject({
      ok: false,
      problem: { code: "password_wrong" },
    });
    const token = await remote.pair("secret", "ideapad");
    expect(token.ok && /^[0-9a-f]{64}$/.test(token.value)).toBe(true);
    expect(remote.token).toBe(token.ok ? token.value : null);
  });

  it("forwards a request, and hands back the server's problem as the window's", async () => {
    const unpaired = await client();
    expect(await unpaired.request({ type: "library:current" })).toMatchObject({
      ok: false,
      problem: { code: "not_paired" },
    });

    const remote = await paired();
    expect(await remote.request({ type: "settings:read" })).toEqual({
      ok: true,
      value: { echoed: "settings:read" },
    });
    // Widened by ADR-0074 §3.3: the view is written to the library.
    expect(await remote.request({ type: "settings:write", fitVideoToWindow: true })).toMatchObject({
      ok: true,
    });
    expect(await remote.request({ type: "library:rename", name: "lain" })).toMatchObject({
      ok: false,
      problem: { code: "not_allowed_remotely" },
    });
    expect(await remote.request({ type: "asset:detail", id: "ABCDEFGHJKMN" })).toMatchObject({
      ok: false,
      problem: { code: "unknown_asset", message: "no such asset" },
    });
  });

  it("takes a text as large as the editor saves", async () => {
    const remote = await paired();
    const text = "\u0001".repeat(2 * 1024 * 1024);
    const answer = await remote.request({
      type: "asset:saveText",
      id: "ABCDEFGHJKMN",
      text,
      size: 1,
      mtimeMs: 1,
      bom: false,
      crlf: false,
      force: false,
    });
    expect(answer).toMatchObject({ ok: true });
  });
});

describe("bytes", () => {
  it("answers a roost:// request from /bytes/ at the same path, with its range", async () => {
    const remote = await paired();
    const answer = await remote.bytes(
      new Request("roost://thumb/ABCDEFGHJKMN@256?v=7", { headers: { range: "bytes=0-3" } }),
    );
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("image/webp");
    expect(await answer.text()).toBe("PICTURE");
    expect(bytesAsked).toEqual(["roost://thumb/ABCDEFGHJKMN@256?v=7 bytes=0-3"]);
  });

  it("is a 502 when the server has gone, which an <img> shows as nothing", async () => {
    const remote = await paired();
    await sharing.stop();
    expect((await remote.bytes(new Request("roost://thumb/ABCDEFGHJKMN@256"))).status).toBe(502);
  });

  it("downloads a file, and refuses to write over one already there", async () => {
    const remote = await paired();
    const path = join(dir, "copy.png");
    expect(await remote.download("ABCDEFGHJKMN", path)).toBe(true);
    expect(await readFile(path, "utf8")).toBe("PICTURE");
    expect(bytesAsked).toEqual(["roost://file/ABCDEFGHJKMN "]);
    expect(await remote.download("ABCDEFGHJKMN", path)).toBe(false);
  });
});

describe("events", () => {
  it("hands on the server's events, and ends when the device is unpaired", async () => {
    const remote = await paired();
    const seen: Event[] = [];
    const ended = new Promise<StreamEnd>((resolve) => {
      const stop = remote.events({
        event: (event) => seen.push(event),
        state: () => undefined,
        ended: (why) => {
          stop();
          resolve(why);
        },
      });
    });

    while ((await sharing.status()).devices.length === 0) await tick();
    // The stream is open once the server has written to it; until then an
    // event has nobody to go to.
    for (let i = 0; i < 100 && seen.length === 0; i++) {
      sharing.emit({ type: "library:changed" });
      await tick();
    }
    expect(seen[0]).toEqual({ type: "library:changed" });

    const [device] = (await sharing.status()).devices;
    await sharing.revoke(device?.id ?? "");
    expect(await ended).toBe("not_paired");
  });
});

describe("when the library stops being shared", () => {
  it("says library:lost before the stream ends, so a client does not reconnect to nothing", async () => {
    const remote = await paired();
    const seen: Event[] = [];
    const states: string[] = [];
    const stop = remote.events({
      event: (event) => seen.push(event),
      state: (state) => states.push(state),
      ended: () => undefined,
    });
    // Open once the server has written to it, as above.
    for (let i = 0; i < 100 && seen.length === 0; i++) {
      sharing.emit({ type: "library:changed" });
      await tick();
    }
    await sharing.follow(undefined);
    for (let i = 0; i < 100 && !seen.some((event) => event.type === "library:lost"); i++) {
      await tick();
    }
    stop();
    expect(seen.find((event) => event.type === "library:lost")).toMatchObject({
      type: "library:lost",
      name: "pribadi",
      movedTo: null,
    });
  });
});

describe("the list of libraries on other machines", () => {
  const seal: TokenSeal = {
    seal: (token) => `sealed:${token}`,
    open: (sealed) => (sealed.startsWith("sealed:") ? sealed.slice(7) : null),
  };

  it("names each library by its address and id, and keeps a token only sealed", async () => {
    let now = 100;
    const libraries = new RemoteLibraries(join(dir, "state"), seal, () => now);
    const entry = await libraries.remember("http://192.168.1.20:7387", {
      id: LIBRARY_ID,
      name: "pribadi",
    });
    expect(entry.key).toBe(remoteKey("http://192.168.1.20:7387", LIBRARY_ID));
    expect(isRemoteKey(entry.key)).toBe(true);
    expect(isRemoteKey("/home/orion/pribadi.roost")).toBe(false);

    await libraries.setToken(entry.key, "f".repeat(64));
    expect(await libraries.token(entry.key)).toBe("f".repeat(64));
    const file = await readFile(join(dir, "state", "remote-client", "libraries.json"), "utf8");
    expect(file).toContain(`sealed:${"f".repeat(64)}`);

    now = 200;
    const other = await libraries.remember("http://192.168.1.21:7387", { id: "x", name: "kerja" });
    expect((await libraries.list()).map((library) => library.name)).toEqual(["kerja", "pribadi"]);
    await libraries.pin(entry.key, true);
    expect((await libraries.list()).map((library) => library.name)).toEqual(["pribadi", "kerja"]);

    // Found again: the token stays.
    await libraries.remember("http://192.168.1.20:7387", { id: LIBRARY_ID, name: "pribadi2" });
    expect(await libraries.token(entry.key)).toBe("f".repeat(64));

    await libraries.forget(other.key);
    expect((await libraries.list()).map((library) => library.key)).toEqual([entry.key]);
  });

  it("remembers no token where there is no keyring to seal it with", async () => {
    const libraries = new RemoteLibraries(join(dir, "state"), {
      seal: () => null,
      open: () => null,
    });
    const entry = await libraries.remember("http://192.168.1.20:7387", { id: "x", name: "a" });
    await libraries.setToken(entry.key, "f".repeat(64));
    expect(await libraries.token(entry.key)).toBeNull();
    const file = await readFile(join(dir, "state", "remote-client", "libraries.json"), "utf8");
    expect(file).not.toContain("f".repeat(64));
  });
});

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}
