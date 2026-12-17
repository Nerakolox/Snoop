import { tr } from "../i18n";
// 报告导出成图 —— 前端自截图工具。
//
// 方案（已确认）：SVG <foreignObject> 包真实 DOM → <canvas> → PNG 字节。
// Tauri 2 / wry 均无窗口截图 API，官方插件是新依赖且不支持隐藏窗口；foreignObject 是
// 唯一零依赖、跨平台、像素精确（canvas 位图定死，免疫系统 DPI 缩放）的路径。
// 导出图所有资源都是 data URI（app 图标 / Snoop 图标 ?inline / 二维码 ?inline），canvas 不会被污染。
//
// 版式统一后导出图与应用内是**同一张** ReportSheet：固定宽度、高度按内容自适应，
// 不锁比例、不裁切。宽度由纸张根节点内联写入，导出时以节点的 offsetWidth /
// offsetHeight 作为 canvas 尺寸，内容超了不会像旧固定 1920 那样被切掉。

function nextTwoFrames(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(tr("导出图 SVG 渲染失败")));
    img.src = url;
  });
}

function buildSvg(node: HTMLElement, width: number, height: number, css: string): string {
  // 序列化必须用 XMLSerializer，不能用 node.outerHTML：outerHTML 走 HTML 序列化，
  // void 元素（<img>/<br>/<input>）不会补斜杠，产出的字符串不是合法 XML，SVG 会加载失败。
  // XMLSerializer 走 XHTML 序列化，自动 <img/> 自闭合、自动把文本/属性里的 & < > 转义
  // （如应用名 "AT&T" 会变 AT&amp;T）。样式是纯字符串（sheet.css?inline），不进 DOM、
  // 不会被 serializer 二次转义，手动包 <![CDATA[]]>（CSS 里只忌出现 "]]>"，本文件没有）。
  const body = new XMLSerializer().serializeToString(node);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`,
    `<foreignObject width="${width}" height="${height}">`,
    `<div xmlns="http://www.w3.org/1999/xhtml">`,
    `<style><![CDATA[${css}]]></style>`,
    body,
    `</div>`,
    `</foreignObject>`,
    `</svg>`,
  ].join("");
}

/**
 * 把已布局好的 DOM 节点渲染成固定像素的 PNG，返回保存命令所需的 Base64。
 *
 * 时序（本批最容易出错处，**绝不用 setTimeout 当完成信号**）：
 *   document.fonts.ready → 节点内所有 <img> decode/complete → 两帧 rAF → foreignObject → canvas。
 * 任何一条没等到就截图，产出的图会缺字体或空白图标。
 *
 * @param css 导出卡的自包含样式文本（`sheet.css?inline`）。foreignObject 独立渲染，
 *            拿不到主文档的 <style>，必须把样式连同 box-sizing / 字体栈一起内嵌。
 */
export async function captureNodeAsPng(
  node: HTMLElement,
  width: number,
  height: number,
  css: string,
): Promise<string> {
  // 1. 字体就绪（当前只有系统字体栈，秒回；保留以防未来引入 webfont）
  await document.fonts.ready;

  // 2. 节点内所有图片解码完成（图标已预解析为 data URI，这里兜底；单张失败不阻塞整体）
  const imgs = Array.from(node.querySelectorAll("img"));
  await Promise.all(
    imgs.map((img) => {
      if (img.complete && img.naturalWidth > 0) return Promise.resolve();
      return img.decode().catch(() => {});
    }),
  );

  // 3. 布局稳定：嵌套两层 rAF
  await nextTwoFrames();

  // 4. 序列化 DOM → foreignObject SVG
  const svg = buildSvg(node, width, height, css);

  // SVG 用 data URI 加载，不用 URL.createObjectURL(blob)：Chromium 下 blob URL + <foreignObject>
  // 画到 canvas 会触发污染（getImageData 抛 SecurityError）；data URI 与内部图片/样式同为
  // data URI，整条链同源、canvas 保持 clean。encodeURIComponent 会把非 ASCII 展开（中文
  // 一字 9 字符），体积略大于 base64；当前总量可控，若日后变大可改 base64 data URI。
  const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const img = await loadImage(svgUrl);

  const canvas = document.createElement("canvas");
  try {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(tr("无法创建 canvas 2D 上下文"));
    if (canvas.width !== width || canvas.height !== height) {
      throw new Error(
        tr("canvas 尺寸异常：期望 {0}×{1}，实际 {2}×{3}", width, height, canvas.width, canvas.height),
      );
    }
    ctx.drawImage(img, 0, 0, width, height);

    const prefix = "data:image/png;base64,";
    let png: string;
    try {
      png = canvas.toDataURL("image/png");
    } catch (error) {
      if (error instanceof DOMException && error.name === "SecurityError") {
        throw new Error(tr("导出图 canvas 被污染：存在跨域图片资源"));
      }
      throw error;
    }
    if (!png.startsWith(prefix) || png.length === prefix.length) {
      throw new Error(tr("canvas 转 PNG 失败"));
    }
    return png.slice(prefix.length);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
