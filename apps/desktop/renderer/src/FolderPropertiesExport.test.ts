// roost-props (temporary): tests for Export file properties… (ADR-0081),
// removed with it.
import { describe, expect, it } from "vitest";
import { exportingPropertiesLine, propertiesExportLine } from "./FolderPropertiesExport.js";

describe("what the status bar says about a folder's properties export (ADR-0081)", () => {
  const report = {
    directory: "Bali properties",
    files: 1500,
    subtitles: 12,
    missing: 0,
    failed: 0,
  };

  it("names the folder and counts the files and subtitles", () => {
    expect(propertiesExportLine(report, "Bali")).toBe(
      "Exported properties of Bali: 1,500 files · 12 subtitles",
    );
    expect(propertiesExportLine({ ...report, files: 1, subtitles: 0 }, "Bali")).toBe(
      "Exported properties of Bali: 1 file",
    );
  });

  it("says when the directory had to be numbered, and what else happened", () => {
    expect(
      propertiesExportLine(
        { ...report, directory: "Bali properties (2)", subtitles: 1, missing: 2, failed: 1 },
        "Bali",
      ),
    ).toBe(
      "Exported properties of Bali as Bali properties (2): 1,500 files · 1 subtitle · 2 not on this machine · 1 failed",
    );
  });

  it("counts while it runs", () => {
    expect(exportingPropertiesLine("Bali", undefined)).toBe("Exporting properties of Bali…");
    expect(exportingPropertiesLine("Bali", { done: 120, total: 1500 })).toBe(
      "Exporting properties of Bali… 120 of 1,500",
    );
  });
});
