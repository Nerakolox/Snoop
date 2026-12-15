import { CubeUVReflectionMapping, DataTexture, HalfFloatType, LinearFilter, RGBAFormat } from "three";
import roomUrl from "./keyboard-room.bin?url&inline";

// scripts/bake-keyboard-room.mjs 预滤波原 RoomEnvironment，避免每个 WebGL 上下文重跑 PMREM。
// 粗糙度 >= 0.21 时只采样 16px 及以下的 mip；保留原始半浮点精度和 CubeUV 布局。
const width = 336;
const height = 64;
const bytes = Uint8Array.from(atob(roomUrl.split(",")[1]), c => c.charCodeAt(0));
const luminance = new Uint16Array(bytes.buffer);
const pixels = new Uint16Array(width * height * 4);
for (let i = 0; i < luminance.length; i++) {
  const offset = i * 4;
  pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = luminance[i];
  pixels[offset + 3] = 0x3c00; // float16(1)
}

export function buildKeyboardRoom() {
  // 仅共享只读像素；纹理仍随各自的渲染器销毁和恢复。
  const texture = new DataTexture(pixels, width, height, RGBAFormat, HalfFloatType);
  texture.mapping = CubeUVReflectionMapping;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
