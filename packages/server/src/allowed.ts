import type { EventType, RequestType } from "@roost/contract";

/**
 * The requests a paired device may send: a phone, or a window on another
 * machine (ADR-0072 §3.6, widened by ADR-0074 §3.3).
 *
 * A list of what is allowed rather than of what is not, so that a request
 * added to the contract later is refused here until somebody decides it means
 * something away from the machine. Everything not on it either needs this
 * machine's filesystem or desktop — a path, a dialog, the clipboard, *Open
 * externally* — or is kept for the owner at this machine: the password, the
 * library's name and folder, who may connect, installing, a transfer.
 *
 * **One list for every device.** A device says what it is, so a list per kind
 * would rest on the device's own word; a phone simply does not send what it has
 * no screen for.
 *
 * Deleting for good is on it, at the owner's choice. The server cannot see a
 * confirmation, so `REMOTE.md` requires the client to ask what the window asks
 * before it sends one.
 */
export const REMOTE_REQUESTS: ReadonlySet<RequestType> = new Set<RequestType>([
  // Reading.
  "library:current",
  "library:stats",
  "library:sidebar",
  "assets:page",
  "assets:count",
  "query:check",
  "query:split",
  "query:join",
  "query:subfolders",
  "facets:vocabulary",
  "settings:read",
  "asset:detail",
  "asset:summary",
  "asset:readText",
  "folder:covers",
  "folder:find",
  "folder:deletePreview",
  "assets:deleteInFolderPreview",
  "tags:list",
  "derive:status",
  "derive:onScreen",
  // Writing, every one of them journalled as the window's is.
  "asset:rate",
  "asset:note",
  "asset:source",
  "asset:rename",
  "asset:tagAdd",
  "asset:tagRemove",
  "asset:folderAdd",
  "asset:folderRemove",
  "folder:create",
  "folder:rename",
  "folder:move",
  "tag:create",
  "tag:rename",
  "tag:group",
  "tagGroup:create",
  "tagGroup:rename",
  "comment:add",
  "comment:set",
  "comment:remove",
  "assets:trash",
  "assets:restore",
  "assets:deleteInFolder",
  // ADR-0074 §3.3: what a window elsewhere needs to behave as one here does.
  // Every one of them is the engine's work and carries no path.
  "settings:write",
  "asset:saveText",
  "asset:create",
  "asset:poster",
  "asset:subtitleDelete",
  "asset:thumbnailRefresh",
  "asset:thumbnailClear",
  "derive:failures",
  "derive:retry",
  "derive:retryAsset",
  "library:reclaimable",
  "library:reclaim",
  // Deleting for good.
  "assets:remove",
  "assets:emptyTrash",
  "folder:delete",
  "tag:delete",
  "tagGroup:delete",
]);

/**
 * The events a phone hears (ADR-0072 §3.3): what makes a listing stale, a
 * picture newly drawn, and the library renamed or gone. The rest are progress
 * of work a phone did not start.
 */
export const REMOTE_EVENTS: ReadonlySet<EventType> = new Set<EventType>([
  "library:changed",
  "assets:derived",
  "library:renamed",
  "library:lost",
]);
