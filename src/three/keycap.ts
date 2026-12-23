import {
  CanvasTexture, Color, InstancedBufferAttribute, LinearMipmapLinearFilter,
  MeshStandardMaterial, type BufferGeometry,
} from "three";
import type { LayoutKey } from "../keyboardLayout";
import { holidayCodes, type Holiday } from "../holidays/calendar";
import { perimeter, Surface } from "./surface";

export type RowType = "R1" | "R2" | "R3" | "R4" | "R5";
type RowProfile = { height: number; tiltDeg: number; dish: number };

// 低弧球面键帽。以基准键距 U 为单位，主行最低，底排稍抬向指尖。
export const ROW_PROFILES: Record<RowType, RowProfile> = {
  R1: { height: 0.515, tiltDeg: 4, dish: 0.012 },
  R2: { height: 0.475, tiltDeg: 2, dish: 0.013 },
  R3: { height: 0.448, tiltDeg: 1, dish: 0.014 },
  R4: { height: 0.46, tiltDeg: -2, dish: 0.012 },
  R5: { height: 0.48, tiltDeg: -4, dish: 0.011 },
};

const ROW_TYPES: RowType[] = ["R1", "R2", "R3", "R4", "R5"];

/** 一个配列内「行序号 → 行型」的判定上下文，覆盖任意行数（不限 104/87 的固定 6 行）。 */
export type RowContext = {
  /** 取某个键在本配列里的行序号（从上往下，0-based）。 */
  rowOf: (key: LayoutKey) => number;
  /** 本配列总行数。 */
  totalRows: number;
};

/**
 * 按「本配列总行数」把行序号映射到行型。
 *
 * 6 排是标准配列，直接按主键区行高映射：R1 / R1 / R2 / R3 / R4 / R4
 * （数字排与 Fn 排共用 R1，底排与空格排共用 R4）—— 不能线性均分，
 * 否则空格行会落到 R5 被压塌。
 *
 * 其余行数仍走线性映射（夹取到端点），保证 60%/40% 等配列也有合理档位。
 */
export function rowTypeForIndex(rowIndex: number, totalRows: number): RowType {
  if (totalRows <= 1) return "R3";
  if (totalRows === 6) {
    const sixRow: RowType[] = ["R1", "R1", "R2", "R3", "R4", "R4"];
    return sixRow[Math.max(0, Math.min(5, rowIndex))];
  }
  const t = rowIndex / (totalRows - 1);
  const level = Math.round(t * (ROW_TYPES.length - 1));
  return ROW_TYPES[Math.max(0, Math.min(ROW_TYPES.length - 1, level))];
}

/**
 * 算出一个配列的行判定上下文：优先用键上的 `row` 字段；配列里任何键缺这个字段
 * （旧数据 / 未跑过迁移），整体按 y 值聚类兜底，不因缺字段而炸。
 */
export function computeRowContext(keys: LayoutKey[]): RowContext {
  if (keys.length > 0 && keys.every((k) => typeof k.row === "number")) {
    const maxRow = keys.reduce((m, k) => Math.max(m, k.row as number), 0);
    return { rowOf: (k) => k.row as number, totalRows: maxRow + 1 };
  }
  const ys = [...new Set(keys.map((k) => Math.round(k.y * 2) / 2))].sort((a, b) => a - b);
  const indexByY = new Map(ys.map((y, i) => [y, i]));
  return {
    rowOf: (k) => indexByY.get(Math.round(k.y * 2) / 2) ?? 0,
    totalRows: Math.max(1, ys.length),
  };
}

/** 取一个键所属的行型，需先用 `computeRowContext(keys)` 算出上下文。 */
export function rowTypeOf(key: LayoutKey, ctx: RowContext): RowType {
  return rowTypeForIndex(ctx.rowOf(key), ctx.totalRows);
}


/** 裙边、收腰、圆肩和指腹曲面都用实际 U 建模，宽键只延长中段。
 * 空格沿前后方向外凸，F/J 及小键盘 5 的定位条跟随键面斜率。 */
export type CapShape = "dish" | "space" | "home";
export function capShape(key: LayoutKey): CapShape {
  if (key.code === "Space") return "space";
  return key.code === "KeyF" || key.code === "KeyJ" || key.code === "Numpad5" ? "home" : "dish";
}

export function buildKeycapGeometry(
  profile: RowProfile, widthU: number, depthU: number, shape: CapShape,
): BufferGeometry {
  const surface = new Surface();
  const hx = Math.max(0.05, widthU / 2), hz = Math.max(0.05, depthU / 2);
  const size = Math.min(1, Math.min(hx, hz) * 2.2);
  const space = shape === "space";
  const taper = (space ? 0.04 : 0.056) * size;
  const shoulder = 0.068 * size;
  const topX = hx - taper - shoulder, topZ = hz - taper - shoulder;
  const radius = 0.143 * size;
  const crown = profile.height;
  const slope = Math.tan(profile.tiltDeg * Math.PI / 180) / Math.max(1, depthU);
  const kx = space ? 0 : profile.dish * 0.66 / (topX * topX);
  const kz = (space ? -0.018 : profile.dish * 0.34) / (topZ * topZ);
  const yAt = (x: number, z: number) =>
    crown - (space ? 0 : profile.dish) - z * slope + kx * x * x + kz * z * z;

  let last = -1;
  function ring(
    halfX: number, halfZ: number, r: number, shade: number,
    height: (x: number, z: number) => number, side: number, up: number, face = false,
  ) {
    const start = surface.count;
    perimeter(halfX, halfZ, r, 5, 6, (x, z, nx, nz) => {
      const u = Math.max(0, Math.min(1, 0.5 + x / (topX * 2)));
      const v = Math.max(0, Math.min(1, 0.5 + z / (topZ * 2)));
      surface.vertex(x, height(x, z), z,
        nx * side - (face ? 2 * x * kx * up : 0), up,
        nz * side + (face ? (slope - 2 * z * kz) * up : 0),
        shade, u, v);
    });
    if (last !== -1) surface.join(last, start);
    last = start;
  }

  // 在裙边下卷一圈。下段收光，往上逐渐露出受光的圆肩。
  ring(hx - 0.032 * size, hz - 0.032 * size, radius * 0.7, 0.2, () => 0, 0, -1);
  surface.seal(0, true);
  ring(hx - 0.006 * size, hz - 0.006 * size, radius * 0.86, 0.24, () => 0.014, 1, -0.5);
  ring(hx, hz, radius * 0.92, 0.34, () => 0.058, 1, 0);
  ring(hx - taper * 0.24, hz - taper * 0.24, radius, 0.57, () => 0.17, 1, 0.18);
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    const a = t * Math.PI / 2;
    const outward = Math.cos(a), up = Math.sin(a);
    const off = shoulder * outward;
    ring(topX + off, topZ + off, radius - shoulder + off, 0.8 + 0.2 * up,
      (x, z) => yAt(x, z) - shoulder * (1 - up), outward, up + 0.21 * outward, true);
  }
  for (const t of [0.75, 0.5, 0.25]) {
    ring(topX * t, topZ * t, (radius - shoulder) * t, 1, yAt, 0, 1, true);
  }
  const center = surface.count;
  surface.vertex(0, yAt(0, 0), 0, 0, 1, slope, 1, 0.5, 0.5);
  for (let i = last; i < center; i++) {
    surface.indices.push(i, center, i === center - 1 ? last : i + 1);
  }

  if (shape === "home" && topX > 0.15 && topZ > 0.15) {
    let base = -1;
    for (const [r, y, up] of [[0.023, -0.004, 0], [0.019, 0.009, 0.45], [0.012, 0.015, 1]]) {
      const start = surface.count;
      perimeter(0.098 + r, r, r, 5, 1, (x, z, nx, nz) => {
        const pz = topZ * 0.75 + z;
        surface.vertex(x, yAt(x, pz) + y, pz, nx * (1 - up), up, nz * (1 - up), 0.86);
      });
      if (base !== -1) surface.join(base, start);
      base = start;
    }
    surface.seal(base);
  }
  return surface.geometry();
}

export type AtlasCell = { u0: number; v0: number; scaleU: number; scaleV: number };

export type KeycapAtlas = {
  texture: CanvasTexture;
  setHoliday: (holiday: Holiday | null) => void;
  /** 与传入 keys 同序，每键一个图集单元（UV 偏移 + 缩放）。 */
  cells: AtlasCell[];
};

const LEGENDS: Record<string, string> = {
  Backspace: "Bksp", CapsLock: "Caps", ContextMenu: "Menu",
  PrintScreen: "Prt", ScrollLock: "Scr", Insert: "Ins", Delete: "Del",
  NumLock: "Num", NumpadEnter: "Ent",
};

export function drawPaw(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.19);
  ctx.scale(size, size);
  ctx.beginPath();
  ctx.moveTo(0, 0.34);
  ctx.bezierCurveTo(-0.56, 0.59, -0.34, -0.12, 0, -0.09);
  ctx.bezierCurveTo(0.34, -0.12, 0.56, 0.59, 0, 0.34);
  ctx.fill();
  for (const sign of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(sign * 0.16, -0.31, 0.109, 0.157, sign * 0.2, 0, Math.PI * 2);
    ctx.ellipse(sign * 0.39, -0.105, 0.093, 0.132, sign * 0.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** 金星、烟花和灯笼直接印在键面前角，随键程移动，不参与拾取。 */
function drawHolidayMark(ctx: CanvasRenderingContext2D, holiday: Holiday) {
  ctx.lineJoin = ctx.lineCap = "round";
  ctx.strokeStyle = "#903B23";
  ctx.fillStyle = "#FFD34B";
  ctx.lineWidth = 0.12;
  if (holiday === "snow") {
    const star = new Path2D("M0-.5 .14-.16 .5-.14 .22.09 .31.45 0 .25 -.31.45 -.22.09 -.5-.14 -.14-.16Z");
    ctx.stroke(star);
    ctx.fill(star);
  } else if (holiday === "year") {
    for (let i = 0; i < 8; i++) {
      ctx.rotate(Math.PI / 4);
      ctx.strokeStyle = i % 2 ? "#FAAD26" : "#C02C42";
      ctx.beginPath();
      ctx.moveTo(0, 0.2);
      ctx.lineTo(0, i % 2 ? 0.5 : 0.39);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(0, 0, 0.12, 0, 2 * Math.PI);
    ctx.fill();
  } else {
    ctx.fillStyle = "#E22D32";
    ctx.beginPath();
    ctx.ellipse(0, -0.06, 0.45, 0.34, 0, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.fill();
    ctx.fillStyle = "#FFCD53";
    ctx.fillRect(-0.24, -0.52, 0.48, 0.13);
    ctx.fillRect(-0.24, 0.27, 0.48, 0.13);
    ctx.fillRect(-0.07, 0.4, 0.14, 0.2);
  }
}

function drawKeyLabel(
  ctx: CanvasRenderingContext2D, key: LayoutKey, cell: { x: number; y: number; w: number; h: number },
  mark: Holiday | null,
) {
  const { x, y, w, h } = cell;
  const unit = Math.min(w / key.w, h / key.h, w, h);
  const compact = mark && w < 2 * unit;
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2 - (compact ? 0.145 * unit : 0));
  // 文字放到内圈后，补偿肩部与视角对纵向笔画的压缩。
  ctx.scale(1, 1.14);
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  function print(label: string, scale: number, dx = 0, dy = 0, limit = 0.93) {
    ctx.font = `600 ${unit * scale}px "Segoe UI", "Helvetica Neue", Arial, sans-serif`;
    const m = ctx.measureText(label);
    const offset = (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    ctx.fillText(label, dx * unit, dy * unit + offset, limit * w);
  }

  const code = key.code ?? "";
  const primary = LEGENDS[code] ?? (key.lower || key.upper);
  if (code === "Space" || (!code && !primary)) {
    drawPaw(ctx, 0, 0, unit * 0.66);
  } else if (code.startsWith("Numpad") && key.upper) {
    print(key.upper, 0.53);
  } else if (code === "MetaLeft" || code === "MetaRight") {
    for (const dx of [-0.215, 0.02]) for (const dy of [-0.215, 0.02]) {
      ctx.fillRect(dx * unit, dy * unit, 0.195 * unit, 0.195 * unit);
    }
  } else if (/^[←↑↓→]$/.test(primary)) {
    ctx.rotate("→↓←↑".indexOf(primary) * Math.PI / 2);
    ctx.scale(unit, unit);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 0.08;
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-0.26, 0); ctx.lineTo(0.26, 0);
    ctx.moveTo(0.052, -0.21); ctx.lineTo(0.26, 0); ctx.lineTo(0.052, 0.21);
    ctx.stroke();
  } else if (key.upper && key.lower && key.upper.toLowerCase() !== key.lower.toLowerCase()) {
    print(primary, 0.49, -0.19, 0.08, 0.48);
    ctx.globalAlpha = 0.75;
    print(key.upper, 0.32, 0.235, -0.16, 0.37);
  } else {
    const single = primary.length === 1;
    print(single ? primary.toUpperCase() : primary, single ? 0.55 : primary.length < 3 ? 0.46 : 0.397,
      0, capShape(key) === "home" ? -0.045 : 0);
  }
  ctx.restore();
  if (mark) {
    ctx.save();
    const size = (compact ? 0.33 : 0.48) * unit;
    ctx.translate(x + w - size * 0.71, y + h - size * 0.71);
    ctx.scale(size * (compact ? 1 : 0.8), size);
    drawHolidayMark(ctx, mark);
    ctx.restore();
  }
}

/** 简单 shelf 装箱：按高度降序逐行放置，够近方形的紧凑图集。 */
function packShelf(rects: { w: number; h: number }[]): {
  W: number;
  H: number;
  placed: { x: number; y: number; w: number; h: number }[];
} {
  const order = rects
    .map((r, i) => ({ ...r, i }))
    .sort((a, b) => b.h - a.h || b.w - a.w);
  const totalArea = rects.reduce((acc, r) => acc + r.w * r.h, 0);
  const targetW = Math.max(1, Math.ceil(Math.sqrt(totalArea) * 1.35));
  const placed = new Array<{ x: number; y: number; w: number; h: number }>(rects.length);
  let shelfY = 0;
  let shelfH = 0;
  let shelfX = 0;
  let maxRowW = 0;
  for (const r of order) {
    if (shelfX > 0 && shelfX + r.w > targetW) {
      shelfY += shelfH;
      shelfX = 0;
      shelfH = 0;
    }
    placed[r.i] = { x: shelfX, y: shelfY, w: r.w, h: r.h };
    shelfX += r.w;
    shelfH = Math.max(shelfH, r.h);
    maxRowW = Math.max(maxRowW, shelfX);
  }
  return { W: Math.max(1, maxRowW), H: Math.max(1, shelfY + shelfH), placed };
}

/**
 * 烘焙整张配列的印字图集。每键单元外留 4px 透明边距，避免线性采样在
 * 相邻单元之间渗色。`dpr` 建议取 `Math.min(devicePixelRatio, 2)`。
 */
export function buildKeycapAtlas(keys: LayoutKey[], dpr: number, holiday: Holiday | null = null): KeycapAtlas {
  // 保持字形的离屏分辨率，极大的自定义配列按总面积收紧。
  const area = keys.reduce((sum, k) => sum + k.w * k.h, 0);
  const px = Math.min(104 * Math.min(dpr, 1.5), 2304 / Math.sqrt(Math.max(area, 1)));
  const rects = keys.map((k) => ({
    w: Math.ceil(k.w * px) + 8,
    h: Math.ceil(k.h * px) + 8,
  }));
  const { W, H, placed } = packShelf(rects);

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable for keycap atlas");
  const cells: AtlasCell[] = new Array(keys.length);
  const paint = (key: LayoutKey, i: number) => {
    const p = placed[i];
    const innerX = p.x + 4;
    const innerY = p.y + 4;
    const innerW = p.w - 8;
    const innerH = p.h - 8;
    ctx.clearRect(p.x, p.y, p.w, p.h);
    drawKeyLabel(ctx, key, { x: innerX, y: innerY, w: innerW, h: innerH },
      holiday && key.code === holidayCodes[holiday] ? holiday : null);
    cells[i] = { u0: innerX / W, v0: innerY / H, scaleU: innerW / W, scaleV: innerH / H };
  };
  keys.forEach(paint);

  const texture = new CanvasTexture(canvas);
  texture.premultiplyAlpha = true;
  // flipY=false：让 UV v 直接对应画布 y（v=0 在键帽上缘），标签方向与图集绘制一致
  texture.flipY = false;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  // 切换日期或应用筛选时只重画关联的键，保留相机、选中态与已有几何。
  function setHoliday(next: Holiday | null) {
    if (holiday === next) return;
    const previous = holiday;
    holiday = next;
    keys.forEach((key, i) => {
      if ((previous && key.code === holidayCodes[previous]) || (next && key.code === holidayCodes[next])) paint(key, i);
    });
    texture.needsUpdate = true;
  }
  return { texture, cells, setHoliday };
}

/** 把图集单元写进几何的实例属性 aUvOffset / aUvScale（与 cells 同序）。 */
export function applyAtlasUvAttributes(geometry: BufferGeometry, cells: AtlasCell[]): void {
  const n = cells.length;
  const offsets = new Float32Array(n * 2);
  const scales = new Float32Array(n * 2);
  cells.forEach((c, i) => {
    offsets[i * 2] = c.u0;
    offsets[i * 2 + 1] = c.v0;
    scales[i * 2] = c.scaleU;
    scales[i * 2 + 1] = c.scaleV;
  });
  geometry.setAttribute("aUvOffset", new InstancedBufferAttribute(offsets, 2));
  geometry.setAttribute("aUvScale", new InstancedBufferAttribute(scales, 2));
}

export function buildKeycapMaterial(atlas: CanvasTexture) {
  const darkText = new Color("#222032");
  const lightText = new Color("#FFFFFF");
  const material = new MeshStandardMaterial({
    roughness: 0.57, metalness: 0, vertexColors: true,
  });

  // 白色印字按帽面亮度选墨色，红金色图案从预乘图集还原。两者共用覆盖率与一次采样。
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uAtlas = { value: atlas };
    shader.uniforms.uTextDark = { value: darkText };
    shader.uniforms.uTextLight = { value: lightText };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        attribute vec2 aUvOffset;
        attribute vec2 aUvScale;
        varying vec2 vTopUv;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vTopUv = aUvOffset + uv * aUvScale;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform sampler2D uAtlas;
        uniform vec3 uTextDark;
        uniform vec3 uTextLight;
        varying vec2 vTopUv;`)
      .replace("#include <opaque_fragment>", `
        vec4 legend = texture2D(uAtlas, vTopUv);
        float glyph = legend.a;
        float lum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
        vec3 ink = mix(uTextLight, uTextDark, step(0.255, lum));
        vec3 pigment = legend.r - legend.b > 0.3 * glyph ? legend.rgb / max(glyph, 0.0001) : sqrt(ink);
        vec3 color = mix(sqrt(outgoingLight), pigment, min(1.0, 1.12 * glyph));
        outgoingLight = color * color;
        #include <opaque_fragment>`);
  };
  return {
    material,
    setTextColors(dark: Color, light: Color) {
      darkText.copy(dark).lerp(light, 0.018);
      lightText.copy(light);
    },
  };
}
