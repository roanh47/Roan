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
describe("intakeFiles notebook edge cases", () => {
  it("a notebook heavy with base64 outputs attaches by its rendered text", async () => {
    const notebook = JSON.stringify({
      cells: [
        {
          cell_type: "code",
          source: "plot()",
          outputs: [
            { output_type: "display_data", data: { "image/png": "A".repeat(400_000), "text/plain": "<Figure>" } },
          ],
        },
      ],
    });
    const intake = await intakeFiles([new File([notebook], "fig.ipynb", { type: "" })], empty);
    expect(intake.refused).toEqual([]);
    expect(intake.texts[0]?.content).toContain("plot()");
    expect(intake.texts[0]?.content).not.toContain("AAAA");
  });

  it("an oversized rendered notebook truncates with a marker instead of refusing", async () => {
    const notebook = JSON.stringify({
      cells: Array.from({ length: 400 }, (_, i) => ({
        cell_type: "markdown",
        source: `cell ${String(i)} ${"x".repeat(300)}`,
      })),
    });
    const intake = await intakeFiles([new File([notebook], "big.ipynb", { type: "" })], empty);
    expect(intake.refused).toEqual([]);
    expect(intake.texts[0]?.content).toContain("Notebook truncated");
    expect((intake.texts[0]?.content.length ?? 0)).toBeLessThan(65_000);
  });

  it("hostile notebook outputs attach inert", async () => {
    const notebook = JSON.stringify({
      cells: [
        {
          cell_type: "code",
          source: "x",
          outputs: [{ output_type: "display_data", data: { "text/html": "<script>alert(1)</script>" } }],
        },
      ],
    });
    const intake = await intakeFiles([new File([notebook], "evil.ipynb", { type: "" })], empty);
    expect(intake.texts[0]?.content).not.toContain("alert(1)");
  });
});

