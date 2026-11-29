import { createContext, useContext } from "react";

/**
 * The machine the open library is on, `192.168.1.20:7387`, when it is not this
 * one (ADR-0074); `undefined` for a library here.
 *
 * A context rather than a prop through every menu and button that offers a
 * gesture a library elsewhere lacks: it changes only when another library is
 * opened, so nothing on screen re-renders for it while the grid scrolls.
 */
export const RemoteContext = createContext<string | undefined>(undefined);

/** Whether the open library is on another machine. */
export function useRemote(): boolean {
  return useContext(RemoteContext) !== undefined;
}
