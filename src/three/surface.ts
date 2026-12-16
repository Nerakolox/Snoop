import { BufferGeometry, Float32BufferAttribute } from "three";

/** 在 XZ 平面沿圆角矩形走一圈。法线取自圆心，直边上的方向始终垂直于边。
 * straight 用于细分键面，保证长边中部也能采样到指腹凹面。 */
export function perimeter(
  hx: number, hz: number, radius: number, segments: number, straight: number,
  visit: (x: number, z: number, nx: number, nz: number) => void,
) {
  const r = Math.min(hx, hz, radius);
  for (let side = 0; side < 4; side++) {
    const cx = (side === 0 || side === 3 ? -1 : 1) * (hx - r);
    const cz = (side < 2 ? -1 : 1) * (hz - r);
    for (let j = 0; j <= segments; j++) {
      const theta = Math.PI + (side + j / segments) * Math.PI / 2;
      const nx = Math.cos(theta), nz = Math.sin(theta);
      visit(cx + r * nx, cz + r * nz, nx, nz);
      if (j !== segments) continue;
      for (let p = 1; p < straight; p++) {
        const t = 1 - 2 * p / straight;
        visit(cx * (side % 2 ? 1 : t) + r * nx, cz * (side % 2 ? t : 1) + r * nz, nx, nz);
      }
    }
  }
}

/** 按连续截面生成索引网格。shade 是壳缝与键根的局部遮蔽系数。 */
export class Surface {
  positions: number[] = [];
  normals: number[] = [];
  colors: number[] = [];
  uvs: number[] = [];
  indices: number[] = [];

  get count() { return this.positions.length / 3; }

  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, shade = 1, u = 0, v = 0) {
    const len = Math.hypot(nx, ny, nz) || 1;
    this.positions.push(x, y, z);
    this.normals.push(nx / len, ny / len, nz / len);
    this.colors.push(shade, shade, shade);
    this.uvs.push(u, v);
  }

  // 从底向顶沿外壁、接着从顶向底沿内壁，两个截面的采样顺序和数量相同。
  join(a: number, b: number) {
    const size = b - a;
    for (let i = 0; i < size; i++) {
      const j = (i + 1) % size;
      this.indices.push(a + i, b + i, b + j, a + i, b + j, a + j);
    }
  }

  seal(start: number, down = false) {
    for (let i = start + 1; i < this.count - 1; i++) {
      if (down) this.indices.push(start, i, i + 1);
      else this.indices.push(start, i + 1, i);
    }
  }

  geometry() {
    const geo = new BufferGeometry();
    geo.setAttribute("position", new Float32BufferAttribute(this.positions, 3));
    geo.setAttribute("normal", new Float32BufferAttribute(this.normals, 3));
    geo.setAttribute("color", new Float32BufferAttribute(this.colors, 3));
    geo.setAttribute("uv", new Float32BufferAttribute(this.uvs, 2));
    geo.setIndex(this.indices);
    return geo;
  }
}
