import { Dialog } from "radix-ui";
import { counted } from "../format.js";
import type { DuplicateQuestion } from "./useImport.js";

/**
 * What an import found was already here, and where else it could go
 * (ADR-0037 §3).
 *
 * A `Dialog` and not an `AlertDialog`: nothing here is destructive and nothing
 * is being confirmed. The run has already finished, and for a duplicate it
 * wrote nothing — so *Ignore all* is not a cancellation, it is the answer the
 * import already gave. Dismissing by clicking away means the same thing.
 *
 * **The other choice adds, it does not move.** An asset belongs to as many
 * folders as it was put in, so filing these into the folder on screen takes
 * them out of nothing. The button says the folder's name for that reason: a
 * button reading *Move* would promise a removal that never happens.
 *
 * Where no folder is open there is nowhere to offer, and the dialog is one
 * button wide — still worth drawing, because "14 files were already here" is
 * the answer to a question somebody is about to ask about a grid that did not
 * grow.
 *
 * **Unless they came from a directory brought across as a folder** (ADR-0058
 * §3.4). Then each one has a folder of its own, the one its directory became,
 * and that is the offer, with or without a folder on screen: the duplicates of
 * a re-imported tree belong in the tree.
 *
 * **And it leads to them** (ADR-0075). *Show them* opens the place holding
 * every asset the run found, and each name opens it with that one selected, so
 * the inspector can say which folders it is in. A name alone was no answer to
 * *where is it*: the library may hold the file under another name, in no
 * folder or in five.
 */
export function DuplicatesDialog({
  question,
  folder,
  onIgnore,
  onFile,
  onShow,
}: {
  readonly question: DuplicateQuestion;
  /** The folder on screen, if one is. */
  readonly folder?: { readonly id: number; readonly name: string };
  readonly onIgnore: () => void;
  /** Files them in `folder`, or each in its own folder for `null`. */
  readonly onFile: (folder: number | null) => void;
  /** Opens the place holding them, with `id` selected if a name was clicked. */
  readonly onShow: (id?: string) => void;
}): React.JSX.Element {
  const rest = question.total - question.preview.length;
  // Two files in different directories can share a name, and even an asset:
  // this is a list of files rather than of names or ids — so the key counts
  // the repeats rather than pretending they are the same row.
  const seen = new Map<string, number>();
  const rows = question.preview.map(({ name, id }) => {
    const nth = (seen.get(name) ?? 0) + 1;
    seen.set(name, nth);
    return { key: `${nth}\u0000${name}`, name, id };
  });

  return (
    <Dialog.Root
      open={true}
      onOpenChange={(next) => {
        if (!next) onIgnore();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">
            {question.total === 1
              ? "1 file was already in this library"
              : `${counted(question.total)} files were already in this library`}
          </Dialog.Title>
          <p className="dialog-body">
            {/* Said plainly, because a grid that did not grow looks like an
                import that failed. Identical bytes have one address
                (RL-11), so this is the ordinary
                outcome of re-importing rather than a fault. */}
            Nothing was copied twice — Roost recognises a file by its contents.
          </p>
          <ul className="duplicate-list">
            {rows.map((row) => (
              <li key={row.key}>
                <button
                  type="button"
                  className="link duplicate-name"
                  title="Show it in the library"
                  onClick={() => onShow(row.id)}
                >
                  {row.name}
                </button>
              </li>
            ))}
            {rest > 0 && <li className="duplicate-rest">…and {counted(rest)} more</li>}
          </ul>
          <div className="dialog-actions">
            <Dialog.Close asChild>
              <button type="button">Ignore all</button>
            </Dialog.Close>
            <button type="button" onClick={() => onShow()}>
              Show them
            </button>
            {question.placed ? (
              <button type="button" onClick={() => onFile(null)}>
                Add to their folders
              </button>
            ) : (
              folder !== undefined && (
                <button type="button" onClick={() => onFile(folder.id)}>
                  Add to {folder.name}
                </button>
              )
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
