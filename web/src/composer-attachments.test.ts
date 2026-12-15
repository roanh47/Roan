import { describe, expect, it } from "vitest";

import { intakeFiles } from "./composer-attachments.js";

const empty = { images: [], texts: [] };

describe("intakeFiles pdf and notebook", () => {
  it("extracts a PDF's text into a text attachment", async () => {
    const content = "BT (Quarterly numbers) Tj ET";
    const pdf = `%PDF-1.7\n1 0 obj\n<< /Length ${String(content.length)} >>\nstream\n${content}\nendstream\nendobj\n%%EOF`;
    const intake = await intakeFiles([new File([pdf], "report.pdf", { type: "application/pdf" })], empty);
    expect(intake.refused).toEqual([]);
    expect(intake.texts).toEqual([{ name: "report.pdf", content: "Quarterly numbers" }]);
  });

  it("refuses a scanned PDF by name with the way forward", async () => {
    const intake = await intakeFiles(
      [new File(["%PDF-1.7 no streams"], "scan.pdf", { type: "application/pdf" })],
      empty,
    );
    expect(intake.texts).toEqual([]);
    expect(intake.refused[0]).toMatch(/scan\.pdf.*no readable text/);
  });

  it("renders a notebook's cells instead of attaching raw JSON", async () => {
    const notebook = JSON.stringify({
      cells: [{ cell_type: "code", source: "print(2)", outputs: [] }],
      metadata: {},
      nbformat: 4,
    });
    const intake = await intakeFiles([new File([notebook], "lab.ipynb", { type: "" })], empty);
    expect(intake.refused).toEqual([]);
    expect(intake.texts[0]?.content).toContain("print(2)");
    expect(intake.texts[0]?.content).not.toContain("nbformat");
  });
});
