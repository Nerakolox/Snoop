// 仅当升级 Three.js、改变室内灯光或材质粗糙度时需要重烘焙。
// 在 Vite 开发页控制台执行 await import('/scripts/bake-keyboard-room.mjs')，下载后置于 src/three/。
import { DataUtils, PMREMGenerator, WebGLRenderer } from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

const renderer = new WebGLRenderer({ antialias: true, alpha: true });
const room = new RoomEnvironment();
const generator = new PMREMGenerator(renderer);
const target = generator.fromScene(room, 0.04);
try {
  // Three r185 的 CubeUV：最低七级共用一排 16×16 的六面体，室内光为灰度。
  const pixels = new Float32Array(336 * 32 * 4);
  renderer.setRenderTarget(target);
  const gl = renderer.getContext();
  gl.readPixels(0, target.height - 64, 336, 32, gl.RGBA, gl.FLOAT, pixels);
  if (gl.getError() !== gl.NO_ERROR || !pixels.some(v => v > 1)) throw new Error("读取 HDR 贴图失败");
  const luminance = Uint16Array.from(pixels.filter((_, i) => i % 4 === 0), DataUtils.toHalfFloat);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([luminance]));
  link.download = "keyboard-room.bin";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
} finally {
  target.dispose();
  generator.dispose();
  room.dispose();
  renderer.dispose();
}
