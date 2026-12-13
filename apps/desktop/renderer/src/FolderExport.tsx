import type {
  SidebarFolderRow,
  WireExportProgress,
  WireFolderExportReport,
  WireProblem,
} from "@roost/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, onEvent } from "./bridge.js";
import { counted } from "./format.js";

/**
 * Export folder…, while it runs (ADR-0080).
 *
 * Held by the window rather than by the menu that started it, as a transfer
 * is: a folder of a few thousand files outlives the menu by minutes, and the
 * status bar is where it says how far it has got. There is no ×, the user's
 * choice: an export takes nothing away, so one left to finish costs only time.
 */
export interface FolderExporting {
  /** The folder's name while one is being exported. */
  readonly running: string | undefined;
  readonly progress: WireExportProgress | undefined;
  readonly start: (folder: SidebarFolderRow) => void;
}

export interface FolderExportOptions {
  readonly onNote: (line: string) => void;
  readonly onProblem: (problem: WireProblem) => void;
}

export function useFolderExport({ onNote, onProblem }: FolderExportOptions): FolderExporting {
  const [running, setRunning] = useState<string | undefined>();
  const [progress, setProgress] = useState<WireExportProgress | undefined>();
  // Read by `start`, which must refuse a second run in the same tick as the
  // first, before a render has drawn the first one.
  const busy = useRef(false);

  useEffect(
    () =>
      onEvent((event) => {
        if (event.type === "export:progress" && busy.current) setProgress(event);
      }),
    [],
  );

  const start = useCallback(
    (folder: SidebarFolderRow) => {
      if (busy.current) {
        onNote("An export is still running — wait for it to finish");
        return;
      }
      busy.current = true;
      // Two round trips, as Export… makes: the dialog is the window's and the
      // copying the engine's.
      void (async () => {
        try {
          const chosen = await invoke({ type: "dialog:chooseLocation" });
          if (!chosen.ok) return onProblem(chosen.problem);
          if (chosen.value === null) return;
          setRunning(folder.name);
          setProgress(undefined);
          const done = await invoke({
            type: "folder:export",
            folder: folder.folder,
            destination: chosen.value,
          });
          if (!done.ok) return onProblem(done.problem);
          onNote(folderExportLine(done.value, folder.name));
        } finally {
          busy.current = false;
          setRunning(undefined);
          setProgress(undefined);
        }
      })();
    },
    [onNote, onProblem],
  );

  return { running, progress, start };
}

/** What the status bar says after a folder was exported. */
export function folderExportLine(report: WireFolderExportReport, name: string): string {
  const files = `${counted(report.exported)} ${report.exported === 1 ? "file" : "files"}`;
  const head =
    report.directory === name ? `Exported ${name}` : `Exported ${name} as ${report.directory}`;
  const parts = [`${head}: ${files}`];
  if (report.folders > 1) parts.push(`${counted(report.folders)} folders`);
  if (report.renamed > 0) parts.push(`${counted(report.renamed)} renamed to avoid a collision`);
  if (report.missing > 0) parts.push(`${counted(report.missing)} not on this machine`);
  if (report.failed > 0) parts.push(`${counted(report.failed)} failed`);
  return parts.join(" · ");
}

/** What the status bar says while one runs. */
export function exportingLine(name: string, progress: WireExportProgress | undefined): string {
  return progress === undefined
    ? `Exporting ${name}…`
    : `Exporting ${name}… ${counted(progress.done)} of ${counted(progress.total)}`;
}

export function FolderExportStatus({
  exporting,
}: {
  readonly exporting: FolderExporting;
}): React.JSX.Element | null {
  if (exporting.running === undefined) return null;
  return (
    <span className="status-job status-export" aria-live="polite">
      {exportingLine(exporting.running, exporting.progress)}
    </span>
  );
}
