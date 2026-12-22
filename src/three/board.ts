/** 机身以键帽底面为 Y=0。边框、键区与附件只在换配列时生成。 */
import {
  CanvasTexture, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  PlaneGeometry, ShapeUtils, SRGBColorSpace, Vector2,
} from "three";
import type { LayoutKey } from "../keyboardLayout";
import { drawPaw } from "./keycap";
import { perimeter, Surface } from "./surface";
import type { ThemeColors } from "./tokens";

export const CASE_BEZEL = 0.39;
export const CASE_BOTTOM = -0.51;
const TOP = 0.145;
const RADIUS = 0.51;

// [距外边缘, 高度, 法线仰角, 遮蔽]。上盖、亮边、接缝、退台底壳共享一个截面。
type Section = [number, number, number, number];
const PROFILE: Section[] = [
  [0.29, CASE_BOTTOM, -90, 0.35],
  [0.18, -0.485, -55, 0.45],
  [0.112, -0.413, -20, 0.6],
  [0.085, -0.327, -8, 0.65],
  [0.085, -0.28, 0, 0.67],
  [0.105, -0.255, 45, 0.22],
  [0.105, -0.21, 0, 0.22],
  [0.04, -0.204, -75, 0.8],
  [0.006, -0.179, -25, 0.92],
  [0, -0.154, 0, 1],
  [0, 0.027, 0, 1],
  [0.008, 0.072, 22, 1],
  [0.035, 0.112, 47, 1.08],
  [0.074, 0.137, 68, 1.08],
  [0.119, TOP, 90, 1],
];

/** 按相邻键共享的边合并键区。先在所有键的边界处分段，错位的字母行和
 * 纵跨两行的键也能抵消内部边。剩下的有向边依次围成主区、方向区等外轮廓。 */
function clusterOutlines(keys: LayoutKey[]) {
  const coords = (values: number[]) => [...new Set(values.map(v => Math.round(v * 10000) / 10000))]
    .sort((a, b) => a - b);
  const xs = coords(keys.flatMap(k => [k.x, k.x + k.w]));
  const zs = coords(keys.flatMap(k => [k.y, k.y + k.h]));
  const ix = new Map(xs.map((v, i) => [Math.round(v * 10000), i]));
  const iz = new Map(zs.map((v, i) => [Math.round(v * 10000), i]));
  const stride = xs.length;
  const filled = new Set<number>();
  for (const k of keys) {
    const endX = ix.get(Math.round((k.x + k.w) * 10000))!;
    const endZ = iz.get(Math.round((k.y + k.h) * 10000))!;
    for (let z = iz.get(Math.round(k.y * 10000))!; z < endZ; z++) {
      for (let x = ix.get(Math.round(k.x * 10000))!; x < endX; x++) filled.add(z * stride + x);
    }
  }
  const edges = new Map<number, number[]>();
  const connect = (start: number, end: number) => {
    const list = edges.get(start) ?? [];
    list.push(end);
    edges.set(start, list);
  };
  for (const i of filled) {
    if (!filled.has(i - stride)) connect(i, i + 1);
    if (!filled.has(i + 1)) connect(i + 1, i + stride + 1);
    if (!filled.has(i + stride)) connect(i + stride + 1, i + stride);
    if (!filled.has(i - 1)) connect(i + stride, i);
  }

  const turns = [1, stride, -1, -stride];
  const loops: Vector2[][] = [];
  while (edges.size) {
    const start = edges.keys().next().value!;
    const loop: Vector2[] = [];
    let at = start, lastDirection = 0;
    do {
      const ends = edges.get(at)!;
      // 两个键区只有角点相接时沿右侧的轮廓继续，防止连成自交环。
      const right = turns[(turns.indexOf(lastDirection) + 1) % 4];
      const next = ends.splice(Math.max(0, ends.indexOf(at + right)), 1)[0];
      if (!ends.length) edges.delete(at);
      if (next - at !== lastDirection) loop.push(new Vector2(xs[at % stride], zs[Math.floor(at / stride)]));
      lastDirection = next - at;
      at = next;
    } while (at !== start);
    const a = loop[0], b = loop[1], c = loop[loop.length - 1];
    if ((a.x === b.x && a.x === c.x) || (a.y === b.y && a.y === c.y)) loop.shift();
    if (ShapeUtils.area(loop) > 0) loops.push(loop);
  }
  return loops;
}

/** 沿键区外边界做等宽倒角。内拐角使用反向圆弧，方向键的 T 形缺口也保留。 */
function bevel(loop: Vector2[], inset: number, visit: (x: number, z: number, nx: number, nz: number) => void) {
  loop.forEach((p, i) => {
    const before = loop[(i + loop.length - 1) % loop.length], after = loop[(i + 1) % loop.length];
    const incoming = p.clone().sub(before).normalize(), outgoing = after.clone().sub(p).normalize();
    const turn = Math.sign(incoming.cross(outgoing));
    const r = Math.min(turn > 0 ? 0.149 : 0.05, p.distanceTo(before) * 0.44, p.distanceTo(after) * 0.44);
    const center = p.clone().addScaledVector(incoming, -r).addScaledVector(outgoing, r);
    const angle = Math.atan2(-incoming.x, incoming.y);
    for (let j = 0; j <= 8; j++) {
      const a = angle + turn * j * Math.PI / 16;
      const nx = Math.cos(a), nz = Math.sin(a);
      const offset = turn * r - Math.min(inset, r * 0.6);
      visit(center.x + nx * offset, center.y + nz * offset, nx, nz);
    }
  });
}

function body(width: number, depth: number, keys: LayoutKey[]) {
  const shell = new Surface();
  let prev = -1;
  const border: Vector2[] = [];
  const holes: Vector2[][] = [];
  const hx = width / 2, hz = depth / 2;
  const add = (x: number, y: number, z: number, nx: number, ny: number, nz: number, shade: number) =>
    shell.vertex(x, y, z, nx, ny, nz, shade, x / width + 0.5, z / depth + 0.5);

  for (const [inset, y, angle, shade] of PROFILE) {
    const start = shell.count;
    const a = angle * Math.PI / 180;
    perimeter(hx - inset, hz - inset, RADIUS - inset, 14, 1, (x, z, nx, nz) => {
      add(x, y, z, nx * Math.cos(a), Math.sin(a), nz * Math.cos(a), shade);
      if (y === TOP) border.push(new Vector2(x, z));
    });
    if (prev === -1) shell.seal(start, true);
    else shell.join(prev, start);
    prev = start;
  }

  // 同一区域的键下方为一整片定位板，仅键区外围与面板相接。
  const panel = prev;
  const wells = new Surface();
  const floor = wells.count;
  perimeter(hx - 0.19, hz - 0.19, RADIUS - 0.19, 10, 1, (x, z) => {
    wells.vertex(x, -0.13, z, 0, 1, 0, 0.57);
  });
  wells.seal(floor);
  for (const loop of clusterOutlines(keys)) {
    const contour: Vector2[] = [];
    const well: Section[] = [
      [0.002, TOP, 90, 0.86],
      [0.012, TOP - 0.015, 130, 0.7],
      [0.015, TOP - 0.037, 180, 0.52],
      [0.015, -0.13, 180, 0.38],
    ];
    let previous = -1;
    for (const [inset, y, angle, shade] of well) {
      const start = wells.count;
      const a = angle * Math.PI / 180;
      bevel(loop, inset, (dx, dz, nx, nz) => {
        const x = dx + CASE_BEZEL - hx, z = dz + CASE_BEZEL - hz;
        if (y === TOP) {
          contour.push(new Vector2(x, z));
          add(x, y, z, 0, 1, 0, 1);
        }
        wells.vertex(x, y, z, nx * Math.cos(a), Math.sin(a), nz * Math.cos(a), shade);
      });
      if (previous !== -1) wells.join(previous, start);
      previous = start;
    }
    holes.push(contour);
  }
  for (const [a, b, c] of ShapeUtils.triangulateShape(border, holes)) {
    shell.indices.push(panel + a, panel + c, panel + b);
  }
  return { shell: shell.geometry(), wells: wells.geometry() };
}

function canvasMap(width: number, height: number, density: number) {
  const canvas = document.createElement("canvas");
  const px = Math.min(density, 2048 / Math.max(width, height));
  canvas.width = Math.ceil(width * px);
  canvas.height = Math.ceil(height * px);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(canvas.width / width, canvas.height / height);
  const map = new CanvasTexture(canvas);
  map.flipY = false;
  return { ctx, map };
}

/** 按整个键区合并一次遮蔽，避免相邻键在面板上形成一排重复的黑斑。 */
function deckAO(w: number, h: number, keys: LayoutKey[]) {
  const { ctx, map } = canvasMap(w, h, 64);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  for (const [spread, alpha] of [[0.11, 0.045], [0.065, 0.08], [0.03, 0.16]]) {
    ctx.fillStyle = `rgba(0,0,0,${alpha})`;
    ctx.beginPath();
    for (const k of keys) {
      ctx.roundRect(k.x + CASE_BEZEL - spread, k.y + CASE_BEZEL - spread,
        k.w + spread * 2, k.h + spread * 2, 0.06 + spread);
    }
    ctx.fill();
  }
  return map;
}

function contactShadow(w: number, h: number) {
  const margin = 0.9;
  const { ctx, map } = canvasMap(w + margin * 2, h + margin * 2, 42);
  for (const [blur, alpha, dy] of [[0.79, 0.011, 0.03], [0.36, 0.024, 0.06], [0.15, 0.042, 0.05]]) {
    ctx.fillStyle = `rgba(17,12,37,${alpha})`;
    for (let i = 0; i < 26; i++) {
      const r = blur * (i / 26) ** 2 - 0.17;
      ctx.beginPath();
      ctx.roundRect(margin - r, margin - r + dy, w + 2 * r, h + 2 * r, RADIUS + r);
      ctx.fill();
    }
  }
  map.flipY = true;
  map.colorSpace = SRGBColorSpace;
  const mesh = new Mesh(
    new PlaneGeometry(w + margin * 2, h + margin * 2),
    new MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = CASE_BOTTOM - 0.015;
  return mesh;
}

// 数字区上方的滚花旋钮。径向细齿与顶面同一网格，刻线沿着顶面伸到圆肩。
function dial() {
  const s = new Surface();
  const sections: Section[] = [
    [0.564, TOP + 0.002, 86, 0.18], [0.548, 0.171, 50, 0.44], [0.525, 0.18, 84, 1.6],
    [0.496, 0.18, 98, 0.5], [0.48, 0.169, 140, 0.12], [0.446, 0.169, 90, 0.12],
    [0.446, 0.22, 0, 0.35], [0.453, 0.24, -30, 0.82], [0.453, 0.43, 0, 1],
    [0.439, 0.462, 30, 1.1], [0.414, 0.48, 68, 1.35], [0.4, 0.484, 90, 0.9],
    [0.37, 0.484, 90, 0.94], [0.364, 0.48, 110, 0.56], [0.352, 0.48, 90, 0.85],
    [0.33, 0.482, 86, 0.94], [0.175, 0.483, 90, 0.93], [0.16, 0.483, 90, 0.93],
  ];
  let prev = -1;
  for (const [r, y, a, shade] of sections) {
    const start = s.count;
    for (let j = 0; j < 144; j++) {
      const theta = j * Math.PI / 72 - Math.PI / 2 - 0.5;
      const groove = r === 0.453 ? (j % 2 === 0 ? 1 : -1) : 0;
      const radial = r + 0.008 * groove;
      const normal = theta + groove * 0.66;
      const angle = a * Math.PI / 180;
      const mark = (j <= 1 || j === 143) && r >= 0.175 && r <= 0.4 && y >= 0.48;
      s.vertex(radial * Math.cos(theta), y, radial * Math.sin(theta),
        Math.cos(normal) * Math.cos(angle), Math.sin(angle), Math.sin(normal) * Math.cos(angle),
        mark ? 0.03 : shade);
    }
    if (prev !== -1) s.join(prev, start);
    prev = start;
  }
  s.seal(prev);
  const mesh = new Mesh(s.geometry(), new MeshStandardMaterial({
    color: 0xdcd9ec, metalness: 0.74, roughness: 0.29, vertexColors: true,
  }));
  mesh.castShadow = true;
  return mesh;
}

function badge() {
  const w = 2.48, h = 0.76;
  const { ctx, map } = canvasMap(w, h, 180);
  ctx.fillStyle = "#242331";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#ffb16d";
  drawPaw(ctx, 0.43, 0.38, 0.43);
  ctx.fillStyle = "#f3eefb";
  ctx.font = 'bold 0.46px "Segoe UI", Arial, sans-serif';
  ctx.textBaseline = "alphabetic";
  ctx.fillText("Snoop", 0.83, 0.512, 1.42);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  const s = new Surface();
  let previous = -1;
  for (const [d, y, up] of [[0, TOP, 0], [0.025, TOP + 0.04, 0.55], [0.063, TOP + 0.056, 1]]) {
    const start = s.count;
    perimeter(w / 2 - d, h / 2 - d, 0.2 - d, 8, 1, (x, z, nx, nz) => {
      s.vertex(x, y, z, nx * (1 - up), up, nz * (1 - up), 1, 0.5 + x / w, 0.5 + z / h);
    });
    if (previous !== -1) s.join(previous, start);
    previous = start;
  }
  s.seal(previous);
  return new Mesh(s.geometry(), new MeshStandardMaterial({ map, roughness: 0.36 }));
}

export function buildBoard(keys: LayoutKey[], width: number, depth: number, theme: ThemeColors) {
  const group = new Group();
  const { shell, wells } = body(width, depth, keys);
  const finish = new MeshStandardMaterial({
    color: theme.caseColor, vertexColors: true, roughness: 0.53, metalness: 0.38,
    map: deckAO(width, depth, keys),
  });
  const casing = new Mesh(shell, finish);
  casing.receiveShadow = true;
  const plate = new MeshStandardMaterial({
    color: theme.plate, vertexColors: true, roughness: 0.72,
  });
  const sockets = new Mesh(wells, plate);
  sockets.receiveShadow = true;
  group.add(casing, sockets, contactShadow(width, depth));

  // 以实际空位为准，避免覆盖紧凑配列或用户自定义键。
  const num = keys.find(k => k.code === "NumLock");
  const up = keys.find(k => k.code === "ArrowUp");
  const free = (x: number, z: number, w: number, h: number) =>
    x >= 0 && z >= 0 && x + w <= width - 2 * CASE_BEZEL + 0.001 &&
    z + h <= depth - 2 * CASE_BEZEL + 0.001 &&
    keys.every(k => k.x + k.w <= x || k.x >= x + w || k.y + k.h <= z || k.y >= z + h);
  if (num && free(num.x, num.y - 1.5, 4, 1.5)) {
    const logo = badge(), wheel = dial();
    const x = num.x + CASE_BEZEL - width / 2;
    const z = num.y - 0.9 + CASE_BEZEL - depth / 2;
    logo.position.set(x + 1.35, 0, z);
    wheel.position.set(x + 3.35, 0, z);
    group.add(logo, wheel);
  } else if (up && free(up.x - 0.8, up.y - 1, 2.6, 1)) {
    const logo = badge();
    logo.scale.set(0.83, 1, 0.83);
    logo.position.set(up.x + 0.5 + CASE_BEZEL - width / 2, 0, up.y - 0.48 + CASE_BEZEL - depth / 2);
    group.add(logo);
  }

  return {
    group,
    recolor(colors: ThemeColors) {
      finish.color.copy(colors.caseColor);
      plate.color.copy(colors.plate);
    },
    dispose() {
      for (const part of group.children) {
        if (part instanceof Mesh) {
          part.geometry.dispose();
          const map = part.material.map;
          if (map) {
            map.dispose();
            if (map.image instanceof HTMLCanvasElement) {
              map.image.width = 0;
              map.image.height = 0;
            }
          }
          part.material.dispose();
        }
      }
    },
  };
}
