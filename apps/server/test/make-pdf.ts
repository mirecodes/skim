/** Writes a small two-page PDF with real text, a box and a caption, so pdftotext and pdftoppm have work to do. */
import fs from "node:fs";

export function makePdf(file: string, salt = "") {
  const pages = [
    ["BT /F1 18 Tf 72 740 Td (A Generated Test Paper) Tj ET", "BT /F1 11 Tf 72 715 Td (Ada Tester, Bo Check  " + salt + ") Tj ET", "0.2 0.4 0.9 rg 100 420 400 200 re f", "BT /F1 10 Tf 72 400 Td (Fig. 1: A box.) Tj ET", "BT /F1 11 Tf 72 370 Td (I. Introduction. Tests catch bugs.) Tj ET"],
    ["BT /F1 11 Tf 72 740 Td (II. Results) Tj ET", "BT /F1 10 Tf 72 715 Td (TABLE I: Accuracy. Baseline 10 percent, ours 20 percent.) Tj ET"],
  ];
  const objs: string[] = [];
  objs.push("<< /Type /Catalog /Pages 2 0 R >>");
  objs.push(`<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  pages.forEach((p, i) => {
    const content = p.join("\n");
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${3 + pages.length * 2} 0 R >> >> /Contents ${4 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  fs.writeFileSync(file, out);
}
