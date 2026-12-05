// One Egg, One Legendary Breakfast
// Procedural "food photograph": a top-down breakfast flat-lay rendered with a
// pure-stdlib Node rasterizer + PNG encoder. No camera, no kitchen — the plate
// is painted pixel by pixel: wooden table, linen napkin, ceramic plate, one
// sunny-side-up egg, buttered toast, coffee, tomato, herbs. Warm morning light.
//
// Output: $MAKEFUN_OUTPUT_DIR/entry.png — 1024x1024, <= 1 MiB.
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

const W = 1024;
const H = 1024;

// ---------- deterministic PRNG (mulberry32) ----------
let seed = 0x9e3779b9;
function rnd(): number {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ---------- float RGB canvas ----------
const px = new Float32Array(W * H * 3);
function setPx(x: number, y: number, r: number, g: number, b: number, a: number): void {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  px[i] = px[i] * (1 - a) + r * a;
  px[i + 1] = px[i + 1] * (1 - a) + g * a;
  px[i + 2] = px[i + 2] * (1 - a) + b * a;
}
// soft-edged filled ellipse (feather = px of falloff)
function ellipse(cx: number, cy: number, rx: number, ry: number, c: [number, number, number], alpha: number, feather = 2): void {
  const x0 = Math.max(0, Math.floor(cx - rx - feather));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + feather));
  const y0 = Math.max(0, Math.floor(cy - ry - feather));
  const y1 = Math.min(H - 1, Math.ceil(cy + ry + feather));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      const d = dx * dx + dy * dy;
      if (d >= 1.04) continue;
      let a = alpha;
      if (d > 0.94) a = alpha * Math.max(0, (1.04 - d) / 0.1);
      setPx(x, y, c[0], c[1], c[2], a);
    }
  }
}
// radial gradient disc: c0 at centre -> c1 at edge
function radialDisc(cx: number, cy: number, r: number, c0: [number, number, number], c1: [number, number, number], alpha = 1, squashY = 1): void {
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(W - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r * squashY));
  const y1 = Math.min(H - 1, Math.ceil(cy + r * squashY));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / r, dy = (y - cy) / (r * squashY);
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > 1) continue;
      const t = d;
      const a = alpha * (d > 0.97 ? Math.max(0, (1 - d) / 0.03) : 1);
      setPx(x, y, c0[0] + (c1[0] - c0[0]) * t, c0[1] + (c1[1] - c0[1]) * t, c0[2] + (c1[2] - c0[2]) * t, a);
    }
  }
}
// organic wobbly blob (radius modulated by sines), filled with a vertical shade
function blob(cx: number, cy: number, rBase: number, wob: number, f1: number, f2: number, ph: number,
  cTop: [number, number, number], cBot: [number, number, number], alpha = 1, squashY = 1): void {
  const x0 = Math.max(0, Math.floor(cx - rBase * 1.3));
  const x1 = Math.min(W - 1, Math.ceil(cx + rBase * 1.3));
  const y0 = Math.max(0, Math.floor(cy - rBase * 1.3 * squashY));
  const y1 = Math.min(H - 1, Math.ceil(cy + rBase * 1.3 * squashY));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rBase, dy = (y - cy) / (rBase * squashY);
      const ang = Math.atan2(dy, dx);
      const rr = 1 + wob * Math.sin(ang * f1 + ph) + wob * 0.6 * Math.sin(ang * f2 + ph * 2.3);
      const d = Math.sqrt(dx * dx + dy * dy) / rr;
      if (d > 1) continue;
      const t = Math.max(0, Math.min(1, (y - (cy - rBase * squashY)) / (2 * rBase * squashY)));
      const a = alpha * (d > 0.97 ? Math.max(0, (1 - d) / 0.03) : 1);
      setPx(x, y, cTop[0] + (cBot[0] - cTop[0]) * t, cTop[1] + (cBot[1] - cTop[1]) * t, cTop[2] + (cBot[2] - cTop[2]) * t, a);
    }
  }
}
// thick soft line (segment distance)
function stroke(x0: number, y0: number, x1: number, y1: number, w: number, c: [number, number, number], alpha: number): void {
  const dx = x1 - x0, dy = y1 - y0;
  const len2 = dx * dx + dy * dy || 1;
  const bx0 = Math.max(0, Math.floor(Math.min(x0, x1) - w));
  const bx1 = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + w));
  const by0 = Math.max(0, Math.floor(Math.min(y0, y1) - w));
  const by1 = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + w));
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      let t = ((x - x0) * dx + (y - y0) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const px2 = x0 + t * dx, py2 = y0 + t * dy;
      const d = Math.hypot(x - px2, y - py2);
      if (d > w) continue;
      const a = alpha * (d > w - 1.5 ? Math.max(0, (w - d) / 1.5) : 1);
      setPx(x, y, c[0], c[1], c[2], a);
    }
  }
}
// rotated rounded-rect (toast / napkin) via inverse rotation + rounded-box SDF
function rrect(cx: number, cy: number, hw: number, hh: number, rot: number, rad: number,
  c: [number, number, number], alpha: number, edge: [number, number, number] | null = null, edgeW = 0): void {
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const x0 = Math.max(0, Math.floor(cx - hw - hh - 4));
  const x1 = Math.min(W - 1, Math.ceil(cx + hw + hh + 4));
  const y0 = Math.max(0, Math.floor(cy - hw - hh - 4));
  const y1 = Math.min(H - 1, Math.ceil(cy + hw + hh + 4));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const lx = (x - cx) * cos + (y - cy) * sin;
      const ly = -(x - cx) * sin + (y - cy) * cos;
      const qx = Math.abs(lx) - (hw - rad), qy = Math.abs(ly) - (hh - rad);
      const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad;
      if (d > 1.5) continue;
      const a = alpha * (d > -1.5 ? Math.max(0, (1.5 - d) / 3) : 1);
      if (edge && edgeW > 0 && d > -edgeW - 1.5) {
        const ea = alpha * Math.max(0, Math.min(1, (d + edgeW + 1.5) / 2));
        setPx(x, y, edge[0], edge[1], edge[2], ea * 0.95);
      } else {
        setPx(x, y, c[0], c[1], c[2], a);
      }
    }
  }
}
// arc stroke (coffee crema swirl / cup handle)
function arc(cx: number, cy: number, r: number, a0: number, a1: number, w: number, c: [number, number, number], alpha: number): void {
  const steps = Math.ceil(Math.abs(a1 - a0) * r / 2);
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (a1 - a0) * (i / steps);
    const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
    ellipse(x, y, w, w, c, alpha, 1);
  }
}

// ---------- palette ----------
const WOOD: [number, number, number] = [122, 78, 40];
const WOOD_DARK: [number, number, number] = [96, 58, 28];
const WOOD_LIGHT: [number, number, number] = [146, 98, 52];
const NAPKIN: [number, number, number] = [143, 164, 128];
const NAPKIN_DARK: [number, number, number] = [120, 142, 106];
const PLATE: [number, number, number] = [248, 245, 238];
const PLATE_SHADE: [number, number, number] = [214, 210, 198];
const RIM_BLUE: [number, number, number] = [96, 128, 158];
const EGG_WHITE: [number, number, number] = [255, 253, 246];
const EGG_EDGE: [number, number, number] = [232, 222, 203];
const YOLK_HI: [number, number, number] = [255, 205, 92];
const YOLK: [number, number, number] = [244, 158, 24];
const YOLK_DEEP: [number, number, number] = [214, 118, 8];
const TOAST_CRUMB: [number, number, number] = [242, 199, 116];
const TOAST_CRUST: [number, number, number] = [168, 104, 28];
const BUTTER: [number, number, number] = [255, 214, 92];
const COFFEE: [number, number, number] = [52, 32, 18];
const CREMA: [number, number, number] = [198, 152, 102];
const CUP: [number, number, number] = [38, 52, 66];
const TOMATO: [number, number, number] = [206, 62, 44];
const CHIVE: [number, number, number] = [64, 128, 52];

// ---------- scene ----------
// 1. wooden table: base + horizontal planks + grain streaks
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const plank = Math.floor(y / 170);
    const band = (plank % 2 === 0) ? 0 : -8;
    const grain = Math.sin((y + Math.sin(x * 0.008) * 14) * 0.045) * 7
      + Math.sin(x * 0.021 + plank * 2.1) * 5;
    const v = band + grain;
    setPx(x, y, WOOD[0] + v, WOOD[1] + v * 0.8, WOOD[2] + v * 0.6, 1);
  }
}
// plank seams
for (const sy of [170, 340, 510, 680, 850]) {
  for (let x = 0; x < W; x++) setPx(x, sy, WOOD_DARK[0], WOOD_DARK[1], WOOD_DARK[2], 0.55);
  for (let x = 0; x < W; x++) setPx(x, sy + 1, WOOD_LIGHT[0], WOOD_LIGHT[1], WOOD_LIGHT[2], 0.25);
}
// warm morning light wash from top-left
radialDisc(300, 220, 900, [255, 214, 150], [255, 214, 150], 0.10);
// soft shadows (drawn before the objects)
ellipse(580, 600, 330, 300, [30, 16, 8], 0.30, 26);   // plate shadow
ellipse(850, 280, 130, 110, [30, 16, 8], 0.28, 20);   // cup shadow
ellipse(350, 330, 190, 110, [30, 16, 8], 0.22, 18);   // toast shadow

// 2. linen napkin peeking under the plate, lower-left
rrect(300, 640, 260, 190, -0.14, 26, NAPKIN, 1);
rrect(300, 640, 260, 190, -0.14, 26, NAPKIN_DARK, 0.25);
// napkin fold lines
stroke(120, 560, 470, 500, 3, NAPKIN_DARK, 0.5);
stroke(140, 700, 480, 640, 3, NAPKIN_DARK, 0.45);

// 3. ceramic plate
radialDisc(560, 540, 332, PLATE, PLATE_SHADE, 1);
ellipse(560, 540, 332, 332, PLATE_SHADE, 0.5, 3);
ellipse(560, 540, 292, 292, PLATE, 1, 2);            // well
arc(560, 540, 312, 0, Math.PI * 2, 2.5, RIM_BLUE, 0.55); // thin blue rim ring
ellipse(560, 540, 292, 292, [255, 255, 255], 0.18, 6);   // sheen

// 4. toast slices (top-left of plate)
rrect(400, 330, 118, 82, -0.35, 22, TOAST_CRUST, 1);
rrect(400, 330, 106, 70, -0.35, 18, TOAST_CRUMB, 1);
rrect(520, 285, 112, 78, 0.22, 22, TOAST_CRUST, 1);
rrect(520, 285, 100, 66, 0.22, 18, TOAST_CRUMB, 1);
// toasted speckle on crumb
for (let i = 0; i < 90; i++) {
  const t = rnd();
  const cx = 400 + (rnd() - 0.5) * 190, cy = 330 + (rnd() - 0.5) * 120;
  ellipse(cx, cy, 2 + rnd() * 4, 2 + rnd() * 3, [176, 116, 40], 0.25 + t * 0.3, 1);
}
// melting butter pats
rrect(410, 335, 26, 18, -0.35, 6, BUTTER, 0.95);
ellipse(404, 330, 10, 6, [255, 240, 170], 0.9, 1);
rrect(528, 290, 24, 16, 0.22, 6, BUTTER, 0.95);
ellipse(522, 285, 9, 5, [255, 240, 170], 0.9, 1);

// 5. the egg — one sunny-side-up egg, centre of the plate
ellipse(566, 574, 192, 172, [118, 102, 82], 0.28, 14); // soft shadow lifts the white off the plate
blob(560, 560, 185, 0.055, 3, 7, 1.7, EGG_WHITE, [216, 202, 178], 1, 0.92);
blob(560, 560, 168, 0.05, 3, 7, 1.7, [255, 255, 250], [244, 236, 220], 0.5, 0.92);
// glossy yolk dome
radialDisc(575, 545, 82, YOLK_HI, YOLK_DEEP, 1, 0.94);
radialDisc(575, 545, 62, YOLK_HI, YOLK, 0.85, 0.94);
ellipse(548, 516, 26, 16, [255, 228, 150], 0.85, 4); // specular highlight
ellipse(600, 570, 14, 8, [255, 214, 120], 0.4, 3);
// chives on the white
stroke(470, 640, 520, 618, 3, CHIVE, 0.9);
stroke(640, 660, 690, 640, 3, CHIVE, 0.9);
stroke(500, 470, 545, 490, 3, CHIVE, 0.85);
stroke(660, 500, 700, 530, 3, CHIVE, 0.8);
// salt + pepper specks on the egg
for (let i = 0; i < 46; i++) {
  const a = rnd() * Math.PI * 2, r = 60 + rnd() * 115;
  const x = 560 + Math.cos(a) * r, y = 560 + Math.sin(a) * r * 0.92;
  ellipse(x, y, 1.6, 1.6, rnd() > 0.5 ? [255, 255, 255] : [40, 30, 22], 0.75, 0.5);
}

// 6. cherry tomato halves (bottom of plate)
radialDisc(700, 745, 34, [232, 96, 72], TOMATO, 1);
ellipse(700, 745, 20, 20, [240, 130, 100], 0.8, 3);
ellipse(690, 736, 7, 5, [255, 190, 150], 0.7, 2);
radialDisc(762, 700, 30, [232, 96, 72], TOMATO, 1);
ellipse(762, 700, 17, 17, [240, 130, 100], 0.8, 3);

// 7. coffee cup, top-right (seen from above)
ellipse(848, 252, 128, 128, [228, 222, 210], 0.9, 6);   // saucer
radialDisc(848, 252, 128, [240, 234, 222], [198, 190, 176], 1);
arc(848, 252, 108, 0, Math.PI * 2, 2, RIM_BLUE, 0.35);
ellipse(848, 252, 96, 96, CUP, 1, 3);                   // cup body
radialDisc(848, 252, 80, [74, 48, 28], COFFEE, 1);      // coffee surface
arc(848, 252, 70, 0, Math.PI * 2, 4, [122, 86, 54], 0.5); // meniscus ring at the rim
ellipse(820, 228, 24, 13, CREMA, 0.5, 4);              // one soft crema patch
ellipse(884, 282, 14, 8, CREMA, 0.4, 3);
arc(944, 252, 34, -1.2, 1.2, 9, CUP, 1);                // handle
ellipse(848, 252, 96, 96, [255, 255, 255], 0.10, 8);    // cup sheen
// spoon beside the cup (fully inside the frame)
stroke(905, 395, 962, 468, 7, [200, 198, 192], 0.95);
ellipse(968, 476, 15, 22, [205, 203, 197], 0.95, 3);

// 8. honey drizzle across the plate edge + a few crumbs (gentle S-curve)
stroke(430, 800, 500, 820, 5, [232, 164, 40], 0.6);
stroke(500, 820, 560, 805, 5, [232, 164, 40], 0.6);
stroke(560, 805, 630, 825, 5, [232, 164, 40], 0.6);
stroke(630, 825, 690, 815, 5, [232, 164, 40], 0.55);
ellipse(500, 820, 8, 5, [244, 182, 60], 0.85, 2); // honey pools where the drizzle turns
ellipse(630, 825, 7, 5, [244, 182, 60], 0.85, 2);
for (let i = 0; i < 26; i++) {
  ellipse(330 + rnd() * 420, 820 + rnd() * 60, 2 + rnd() * 3, 2, [190, 140, 70], 0.5, 1);
}

// 9. warm light + vignette + grain (photographic finish)
// grain is 2x2-block value noise at low amplitude: per-pixel noise would
// blow the PNG past the 1 MiB gate.
function hash2(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (((h ^ (h >>> 16)) >>> 0) / 4294967296) * 2 - 1;
}
radialDisc(300, 200, 950, [255, 220, 160], [255, 220, 160], 0.07);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const dx = (x - 512) / 512, dy = (y - 512) / 512;
    const d = Math.sqrt(dx * dx + dy * dy);
    const vig = d > 0.55 ? 1 - (d - 0.55) * 0.42 : 1;
    const n = hash2(x >> 1, y >> 1) * 4;
    const i = (y * W + x) * 3;
    px[i] = Math.max(0, Math.min(255, px[i] * vig + n));
    px[i + 1] = Math.max(0, Math.min(255, px[i + 1] * vig + n));
    px[i + 2] = Math.max(0, Math.min(255, px[i + 2] * vig + n));
  }
}

// ---------- PNG encoder (per-row filter choice, zlib) ----------
function crc32(buf: Buffer): number {
  let c: number;
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}
function encodePNG(): Buffer {
  const raw = Buffer.alloc((W * 3 + 1) * H);
  const prev = new Uint8Array(W * 3);
  const cur = new Uint8Array(W * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W * 3; x++) cur[x] = Math.max(0, Math.min(255, Math.round(px[(y * W + Math.floor(x / 3)) * 3 + (x % 3)])));
    // try filters 0 (None), 1 (Sub), 2 (Up), 4 (Paeth); keep smallest by abs-sum
    let bestF = 0, bestScore = Infinity, bestRow: Buffer | null = null;
    for (const f of [0, 1, 2, 4]) {
      const row = Buffer.alloc(W * 3);
      let score = 0;
      for (let x = 0; x < W * 3; x++) {
        let v = cur[x];
        const a = x >= 3 ? cur[x - 3] : 0;
        const b = prev[x];
        const c = x >= 3 ? prev[x - 3] : 0;
        if (f === 1) v = (v - a) & 0xff;
        else if (f === 2) v = (v - b) & 0xff;
        else if (f === 4) v = (v - paeth(a, b, c)) & 0xff;
        row[x] = v;
        const s = v > 127 ? 256 - v : v;
        score += s;
      }
      if (score < bestScore) { bestScore = score; bestF = f; bestRow = row; }
    }
    raw[y * (W * 3 + 1)] = bestF;
    (bestRow as Buffer).copy(raw, y * (W * 3 + 1) + 1);
    prev.set(cur);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

// ---------- write + gate self-check ----------
const outDir = process.env.MAKEFUN_OUTPUT_DIR;
if (!outDir) throw new Error("MAKEFUN_OUTPUT_DIR is not set");
fs.mkdirSync(outDir, { recursive: true });
const png = encodePNG();
const outPath = path.join(outDir, "entry.png");
fs.writeFileSync(outPath, png);
const st = fs.statSync(outPath);
if (st.size > 1048576) throw new Error(`entry.png ${st.size} bytes exceeds 1 MiB`);
if (png.readUInt32BE(16) !== 1024 || png.readUInt32BE(20) !== 1024) throw new Error("entry.png is not 1024x1024");
console.log(`wrote ${outPath} (${st.size} bytes, 1024x1024)`);
