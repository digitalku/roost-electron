import { describe, expect, it } from "vitest";
import { exportingLine, folderExportLine } from "./FolderExport.js";

describe("what the status bar says about a folder's export (ADR-0080)", () => {
  const report = { exported: 12, renamed: 0, missing: 0, failed: 0, directory: "Bali", folders: 1 };

  it("names the folder and counts the files", () => {
    expect(folderExportLine(report, "Bali")).toBe("Exported Bali: 12 files");
    expect(folderExportLine({ ...report, exported: 1 }, "Bali")).toBe("Exported Bali: 1 file");
  });

  it("says when the directory had to be numbered, and what else happened", () => {
    expect(
      folderExportLine(
        { ...report, directory: "Bali (2)", folders: 3, renamed: 2, missing: 1, failed: 1 },
        "Bali",
      ),
    ).toBe(
      "Exported Bali as Bali (2): 12 files · 3 folders · 2 renamed to avoid a collision · 1 not on this machine · 1 failed",
    );
  });

  it("counts while it runs", () => {
    expect(exportingLine("Bali", undefined)).toBe("Exporting Bali…");
    expect(exportingLine("Bali", { done: 120, total: 1500 })).toBe("Exporting Bali… 120 of 1,500");
  });
});
