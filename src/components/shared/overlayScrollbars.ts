function canScroll(overflow: string) {
  return overflow === "auto" || overflow === "scroll";
}

// 只沿事件目标向上找实际溢出的滚动区，弹层和动态加载的页面无需逐个注册。
function scrollParent(start: Element | null) {
  for (let node: Element | null = start; node; node = node.parentElement) {
    if (!(node instanceof HTMLElement)) continue;
    const { clientWidth: w, clientHeight: h, scrollWidth, scrollHeight } = node;
    if (!w || !h || (scrollWidth <= w && scrollHeight <= h)) continue;
    // 时间线和年报自带滚动导航。
    if (node.matches(".swimlane-body, .annual-scroll-wrapper")) return null;
    const style = getComputedStyle(node);
    const sw = canScroll(style.overflowX) ? scrollWidth : w;
    const sh = canScroll(style.overflowY) ? scrollHeight : h;
    if (sw > w || sh > h) return { node, w, h, sw, sh };
  }
  return null;
}

// WebView2 使用 fluentOverlay，macOS 通常也有原生浮动条。只在系统仍然
// 分配滚动槽时补绘滑块，保留原滚动容器、键盘操作和 scrollIntoView。
export function installOverlayScrollbars() {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;visibility:hidden;width:80px;height:80px;overflow:scroll";
  document.body.append(probe);
  const overlaid = probe.clientWidth === probe.offsetWidth && probe.clientHeight === probe.offsetHeight;
  probe.remove();
  if (overlaid) return;

  document.documentElement.classList.add("overlay-scrollbars");
  const layer = document.createElement("div");
  layer.className = "scroll-thumbs";
  layer.setAttribute("aria-hidden", "true");
  let active: HTMLElement | null = null;
  let pending: Element | null = null;
  let dragging = false;
  let timer = 0;
  let frame = 0;

  function disconnect() {
    clearTimeout(timer);
    observer.disconnect();
    content.disconnect();
    active = null;
    dragging = false;
  }

  function thumb(vertical: boolean) {
    const el = document.createElement("div");
    el.className = vertical ? "scroll-thumb-y" : "scroll-thumb-x";
    layer.append(el);
    let ratio = 0;
    el.onpointerdown = e => {
      if (e.button !== 0 || !active) return;
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      pending = null;
      dragging = true;
      const target = active;
      const pos = vertical ? target.scrollTop : target.scrollLeft;
      el.onpointermove = move => {
        if (vertical) target.scrollTop = pos + (move.clientY - e.clientY) * ratio;
        else target.scrollLeft = pos + (move.clientX - e.clientX) * ratio;
      };
    };
    el.onlostpointercapture = () => {
      el.onpointermove = null;
      dragging = false;
      reveal();
    };
    return (size: number, extent: number, offset: number, corner: number) => {
      const track = size - corner - 4;
      el.hidden = extent <= size || track <= 0;
      if (el.hidden) return;
      // 小容器至少留出一半拖动行程，长列表的滑块最小为 28px。
      const length = Math.max(Math.min(track / 2, 28), track * size / extent);
      ratio = (extent - size) / (track - length);
      el.style[vertical ? "height" : "width"] = length + "px";
      el.style.transform = `translate${vertical ? "Y" : "X"}(${offset / ratio}px)`;
    };
  }

  const vertical = thumb(true);
  const horizontal = thumb(false);
  function draw() {
    frame = 0;
    const area = scrollParent(pending ?? active);
    const interacted = !!pending;
    pending = null;
    if (!area) {
      disconnect();
      layer.remove();
      return;
    }
    const { node, w, h, sw, sh } = area;
    if (node !== active) {
      disconnect();
      active = node;
      observer.observe(node);
      content.observe(node, { subtree: true, childList: true, characterData: true });
    }
    if (interacted) reveal();
    // 弹窗内的滑块也要处于顶层，并且拖动时仍算点击弹层内部。
    const host = node.closest<HTMLElement>('dialog, [role="dialog"]') ?? document.body;
    const rect = node.getBoundingClientRect();
    const origin = host.getBoundingClientRect();
    const resizer = node instanceof HTMLTextAreaElement && getComputedStyle(node).resize !== "none";
    layer.style.left = rect.left - origin.left + node.clientLeft - host.clientLeft + "px";
    layer.style.top = rect.top - origin.top + node.clientTop - host.clientTop + "px";
    layer.style.width = w + "px";
    layer.style.height = h + "px";
    vertical(h, sh, node.scrollTop, sw > w || resizer ? 10 : 0);
    horizontal(w, sw, node.scrollLeft, sh > h ? 10 : 0);
    if (layer.parentElement !== host) host.append(layer);
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  const observer = new ResizeObserver(schedule);
  const content = new MutationObserver(schedule);
  function reveal() {
    if (!active) return;
    clearTimeout(timer);
    layer.classList.remove("is-idle");
    timer = window.setTimeout(() => {
      if (dragging || layer.matches(":hover")) return;
      disconnect();
      layer.classList.add("is-idle");
      document.addEventListener("pointermove", show, { once: true });
    }, 900);
  }
  layer.onpointerenter = layer.onpointerleave = reveal;
  layer.onwheel = e => {
    if (!active || e.ctrlKey) return;
    e.preventDefault();
    if (e.shiftKey && !e.deltaX) active.scrollLeft += e.deltaY;
    else active.scrollBy(e.deltaX, e.deltaY);
  };

  function show(e: Event) {
    if (!(e.target instanceof Element) || layer.contains(e.target)) return;
    if (!dragging) pending = e.target;
    schedule();
  }

  document.addEventListener("pointerover", show);
  document.addEventListener("scroll", show, true);
  document.addEventListener("input", show);
  document.addEventListener("focusin", show);
  return () => {
    document.removeEventListener("pointerover", show);
    document.removeEventListener("pointermove", show);
    document.removeEventListener("scroll", show, true);
    document.removeEventListener("input", show);
    document.removeEventListener("focusin", show);
    document.documentElement.classList.remove("overlay-scrollbars");
    cancelAnimationFrame(frame);
    disconnect();
    layer.remove();
  };
}
