import type { WireProblem, WireRemoteFound } from "@roost/contract";
import { useEffect, useRef, useState } from "react";
import { invoke } from "../bridge.js";

/**
 * **Connect to a Roost on this network…** in the picker (ADR-0074 §3.2).
 *
 * One field, for the address the other machine's *Share on this network…*
 * dialog lists. What it finds goes in the recent list, and opening it is then
 * opening any library: the password is asked for the first time, by the same
 * prompt a library here uses.
 */
export function ConnectForm({
  busy,
  onFound,
  onCancel,
}: {
  readonly busy: boolean;
  readonly onFound: (found: WireRemoteFound) => void;
  readonly onCancel: () => void;
}): React.JSX.Element {
  const [address, setAddress] = useState("");
  const [looking, setLooking] = useState(false);
  const [problem, setProblem] = useState<WireProblem | undefined>();
  const field = useRef<HTMLInputElement>(null);

  // In the frame after the form appears, as the New library form does: it
  // opened from a click, and the caret is what the click was for.
  useEffect(() => {
    field.current?.focus();
  }, []);

  const find = async (): Promise<void> => {
    if (address.trim() === "") return;
    setLooking(true);
    setProblem(undefined);
    const outcome = await invoke({ type: "remote:find", address });
    setLooking(false);
    if (!outcome.ok) return setProblem(outcome.problem);
    onFound(outcome.value);
  };

  return (
    <form
      className="connect-form"
      onSubmit={(event) => {
        event.preventDefault();
        void find();
      }}
    >
      <label className="field" htmlFor="connect-address">
        <span className="field-label">Address</span>
        <input
          id="connect-address"
          ref={field}
          placeholder="192.168.1.20:7387"
          spellCheck={false}
          autoComplete="off"
          value={address}
          onChange={(changed) => setAddress(changed.target.value)}
        />
      </label>
      <p className="connect-hint">
        On the other machine, open the library and tick <em>Share on this network…</em> in its ☰.
        The address to type is listed there. Both machines need the same version of Roost.
      </p>
      <div className="actions">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          data-variant="primary"
          disabled={busy || looking || address.trim() === ""}
        >
          {looking ? "Connecting…" : "Connect"}
        </button>
      </div>
      {problem !== undefined && (
        <p className="problem" role="alert">
          {problem.message} <code>[{problem.code}]</code>
        </p>
      )}
    </form>
  );
}
