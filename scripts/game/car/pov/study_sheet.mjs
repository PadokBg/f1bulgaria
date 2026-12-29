// Contact sheet for the POV framing study (review aid): beauty PNGs from study.mjs --beauty in a grid, each with label
// lines and, optionally, the decision guides drawn over it: x 40 / 60 % (D2 central band, cyan), y 30 % (D1 target,
// green) and 33 % (D1 hard limit, orange).
//
//   node study_sheet.mjs <spec.json>
//   spec: {out, title?, cols, cellW, cells: [{file, label: [line, ...], guides?: bool} | null (empty cell)]}
import { readFileSync } from 'node:fs';
import sharp from 'sharp';

const spec = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { cols, cellW } = spec;
const PAD = 8;
const LINE = 17;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const labelLines = Math.max(1, ...spec.cells.filter(Boolean).map((c) => c.label?.length ?? 1));
const headH = labelLines * LINE + 6;
const titleH = spec.title ? 34 : 0;

const cells = await Promise.all(spec.cells.map(async (c) => {
    if (!c) return null;
    const meta = await sharp(c.file).metadata();
    const h = Math.round((cellW * meta.height) / meta.width);
    const img = await sharp(c.file).resize(cellW, h).png().toBuffer();
    return { ...c, img, h };
}));
const rows = Math.ceil(cells.length / cols);
const rowH = [];
for (let r = 0; r < rows; r++) rowH.push(Math.max(1, ...cells.slice(r * cols, r * cols + cols).filter(Boolean).map((c) => c.h)));
const W = cols * cellW + (cols + 1) * PAD;
const H = titleH + rowH.reduce((a, h) => a + h + headH + PAD, 0) + PAD;

const layers = [];
if (spec.title) {
    layers.push({ input: Buffer.from(`<svg width="${W}" height="${titleH}"><text x="${PAD}" y="23" font-family="Segoe UI, Arial, sans-serif" `
        + `font-size="18" font-weight="bold" fill="#eeeeee">${esc(spec.title)}</text></svg>`), left: 0, top: 0 });
}
let y = titleH + PAD;
for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
        const c = cells[r * cols + k];
        if (!c) continue;
        const x = PAD + k * (cellW + PAD);
        const text = (c.label ?? []).map((line, i) => `<text x="2" y="${(i + 1) * LINE - 3}" font-family="Segoe UI, Arial, sans-serif" `
            + `font-size="${i === 0 ? 14 : 12.5}" ${i === 0 ? 'font-weight="bold"' : ''} fill="${i === 0 ? '#ffffff' : '#c8c8c8'}">${esc(line)}</text>`).join('');
        layers.push({ input: Buffer.from(`<svg width="${cellW}" height="${headH}">${text}</svg>`), left: x, top: y });
        const top = y + headH;
        layers.push({ input: c.img, left: x, top });
        if (c.guides) {
            const gx = (p) => ((p / 100) * cellW).toFixed(1);
            const gy = (p) => ((p / 100) * c.h).toFixed(1);
            layers.push({ input: Buffer.from(`<svg width="${cellW}" height="${c.h}">`
                + `<line x1="${gx(40)}" y1="0" x2="${gx(40)}" y2="${c.h}" stroke="#39d0ff" stroke-width="1.2" stroke-dasharray="6 5"/>`
                + `<line x1="${gx(60)}" y1="0" x2="${gx(60)}" y2="${c.h}" stroke="#39d0ff" stroke-width="1.2" stroke-dasharray="6 5"/>`
                + `<line x1="0" y1="${gy(30)}" x2="${cellW}" y2="${gy(30)}" stroke="#4be37a" stroke-width="1.2" stroke-dasharray="6 5"/>`
                + `<line x1="0" y1="${gy(33)}" x2="${cellW}" y2="${gy(33)}" stroke="#ffa53a" stroke-width="1.2" stroke-dasharray="3 4"/>`
                + '</svg>'), left: x, top });
        }
    }
    y += rowH[r] + headH + PAD;
}
await sharp({ create: { width: W, height: H, channels: 3, background: { r: 17, g: 17, b: 19 } } }).composite(layers).png().toFile(spec.out);
console.log(`sheet ${spec.out}: ${W}x${H}, ${cells.filter(Boolean).length} cells`);
