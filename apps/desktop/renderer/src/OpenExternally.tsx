import { invoke } from "./bridge.js";
import { useRemote } from "./library/remote.js";

/**
 * **Open externally**, for a file Roost cannot draw (`UI_SPEC.md` §6).
 *
 * Absent for a library on another machine, whose file is not here to hand to an
 * application, until a copy can be saved back (ADR-0074 §3.6).
 */
export function OpenExternally({
  id,
  primary = false,
}: {
  readonly id: string;
  readonly primary?: boolean;
}): React.JSX.Element | null {
  if (useRemote()) return null;
  return (
    <button
      type="button"
      data-variant={primary ? "primary" : undefined}
      onClick={() => void invoke({ type: "asset:openExternally", id })}
    >
      Open externally
    </button>
  );
}
