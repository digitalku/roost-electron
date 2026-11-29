/**
 * `@roost/server` shares a library on the local network (ADR-0072), and is a
 * window's way to open one another machine shares (ADR-0074). It is the
 * transport and nothing else: the routes `REMOTE.md` describes, pairing, the
 * devices, the address filter, and the client that speaks to all of it. Main
 * gives the server the same doors a window has, so a phone or another window
 * gets the window's answers.
 */
export { addressesToType, isLocalAddress } from "./addresses.js";
export { REMOTE_EVENTS, REMOTE_REQUESTS } from "./allowed.js";
export {
  type ClientOptions,
  normaliseAddress,
  RemoteClient,
  type RemoteHello,
  type StreamEnd,
  type StreamListener,
  type StreamState,
} from "./client.js";
export { type Device, DeviceStore } from "./devices.js";
export {
  isRemoteKey,
  type RemoteEntry,
  RemoteLibraries,
  remoteKey,
  type TokenSeal,
} from "./remotes.js";
export {
  DEFAULT_REMOTE_PORT,
  LibrarySharing,
  REMOTE_API_VERSION,
  type SharedLibrary,
  type SharingHost,
  type SharingOptions,
  type SharingStatus,
} from "./sharing.js";
