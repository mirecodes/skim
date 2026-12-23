import sharp from "sharp";

/**
 * Figures are stored as WebP, long side at most 1600 px: sharp in the 760 px reader column at 2x,
 * readable when zoomed, and usually 3-10x smaller than the 300 dpi PNG. White background, since
 * figures stay white in dark mode.
 */
export const FIGURE_MAX = 1600;
export const FIGURE_QUALITY = 82;

/** Photo-heavy figures get a smaller second try so one figure stays under about 250 KB. */
const FIGURE_BUDGET = 250_000;

export async function compressFigure(input: string | Buffer, output: string) {
  const encode = (max: number, quality: number) =>
    sharp(input)
      .flatten({ background: "#ffffff" })
      .resize({ width: max, height: max, fit: "inside", withoutEnlargement: true })
      .webp({ quality, effort: 6, smartSubsample: true })
      .toBuffer();
  let buf = await encode(FIGURE_MAX, FIGURE_QUALITY);
  if (buf.length > FIGURE_BUDGET) buf = await encode(1280, 76);
  await sharp(buf).toFile(output);
}

/** Crop a page render by page fractions (origin top left). */
export async function cropFraction(pagePng: string, c: { x0: number; y0: number; x1: number; y1: number }) {
  const img = sharp(pagePng);
  const { width = 0, height = 0 } = await img.metadata();
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const left = Math.round(clamp(c.x0) * width), top = Math.round(clamp(c.y0) * height);
  return img
    .extract({ left, top, width: Math.max(1, Math.round(clamp(c.x1) * width) - left), height: Math.max(1, Math.round(clamp(c.y1) * height) - top) })
    .png()
    .toBuffer();
}

/** Page image with a 0.1-step grid and labels, so Claude can give crop boxes in page fractions. */
export async function gridPage(pagePng: string, output: string) {
  const img = sharp(pagePng);
  const { width = 0, height = 0 } = await img.metadata();
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`;
  for (let i = 1; i < 10; i++) {
    const x = (width * i) / 10, y = (height * i) / 10;
    svg += `<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="#e0007a" stroke-opacity=".45" stroke-width="1"/>`;
    svg += `<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="#e0007a" stroke-opacity=".45" stroke-width="1"/>`;
    svg += `<text x="${x + 2}" y="12" font-size="11" fill="#e0007a">0.${i}</text><text x="2" y="${y - 2}" font-size="11" fill="#e0007a">0.${i}</text>`;
  }
  await img.composite([{ input: Buffer.from(svg + "</svg>") }]).png().toFile(output);
}
