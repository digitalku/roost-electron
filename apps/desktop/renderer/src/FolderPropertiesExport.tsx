// roost-props (temporary): this whole file is Export file properties…
// (ADR-0081), made for Catalogger's Import File Properties and to be removed
// in one commit with the other lines marked `roost-props (temporary)`.
import type {
  SidebarFolderRow,
  WireExportProgress,
  WireFolderPropertiesReport,
  WireProblem,
} from "@roost/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, onEvent } from "./bridge.js";
import { counted } from "./format.js";

/** Export file properties…, while it runs: Export folder…'s shape (ADR-0080). */
export interface FolderPropertiesExporting {
  /** The folder's name while its properties are being exported. */
  readonly running: string | undefined;
  readonly progress: WireExportProgress | undefined;
  readonly start: (folder: SidebarFolderRow) => void;
}

export interface FolderPropertiesExportOptions {
  readonly onNote: (line: string) => void;
  readonly onProblem: (problem: WireProblem) => void;
  /**
   * Export folder… is running. Both are told how far through `export:progress`,
   * so one waits for the other rather than reading its numbers.
   */
  readonly folderExportRunning: boolean;
}

export function useFolderPropertiesExport({
  onNote,
  onProblem,
  folderExportRunning,
}: FolderPropertiesExportOptions): FolderPropertiesExporting {
  const [running, setRunning] = useState<string | undefined>();
  const [progress, setProgress] = useState<WireExportProgress | undefined>();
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
      if (busy.current || folderExportRunning) {
        onNote("An export is still running — wait for it to finish");
        return;
      }
      busy.current = true;
      void (async () => {
        try {
          const chosen = await invoke({ type: "dialog:chooseLocation" });
          if (!chosen.ok) return onProblem(chosen.problem);
          if (chosen.value === null) return;
          setRunning(folder.name);
          setProgress(undefined);
          const done = await invoke({
            type: "folder:exportProperties",
            folder: folder.folder,
            destination: chosen.value,
          });
          if (!done.ok) return onProblem(done.problem);
          onNote(propertiesExportLine(done.value, folder.name));
        } finally {
          busy.current = false;
          setRunning(undefined);
          setProgress(undefined);
        }
      })();
    },
    [onNote, onProblem, folderExportRunning],
  );

  return { running, progress, start };
}

/** What the status bar says afterwards: `Exported properties of Bali: 1,500 files · 12 subtitles`. */
export function propertiesExportLine(report: WireFolderPropertiesReport, name: string): string {
  const head =
    report.directory === `${name} properties`
      ? `Exported properties of ${name}`
      : `Exported properties of ${name} as ${report.directory}`;
  const parts = [`${head}: ${counted(report.files)} ${report.files === 1 ? "file" : "files"}`];
  if (report.subtitles > 0)
    parts.push(`${counted(report.subtitles)} ${report.subtitles === 1 ? "subtitle" : "subtitles"}`);
  if (report.missing > 0) parts.push(`${counted(report.missing)} not on this machine`);
  if (report.failed > 0) parts.push(`${counted(report.failed)} failed`);
  return parts.join(" · ");
}

/** What the status bar says while it runs. */
export function exportingPropertiesLine(
  name: string,
  progress: WireExportProgress | undefined,
): string {
  return progress === undefined
    ? `Exporting properties of ${name}…`
    : `Exporting properties of ${name}… ${counted(progress.done)} of ${counted(progress.total)}`;
}

export function FolderPropertiesExportStatus({
  exporting,
}: {
  readonly exporting: FolderPropertiesExporting;
}): React.JSX.Element | null {
  if (exporting.running === undefined) return null;
  return (
    <span className="status-job status-export" aria-live="polite">
      {exportingPropertiesLine(exporting.running, exporting.progress)}
    </span>
  );
}
