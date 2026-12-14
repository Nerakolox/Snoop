import gsap from "gsap";

// 时间线自行播放，不占用额外滚动距离。整幕离开后才归零，避免在临界位置反复播放。
export function autoplay(context: gsap.Context, section: HTMLElement, seconds: number) {
  const timeline = gsap.timeline({ paused: true });
  context.add(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.intersectionRatio < 0.01) {
        timeline.pause(0, false);
      } else if (entry.intersectionRatio >= 0.5 && timeline.paused()) {
        timeline.duration(seconds).play();
      }
    }, {
      root: section.closest(".annual-scroll-wrapper"),
      threshold: [0.01, 0.5],
    });
    observer.observe(section);
    return () => observer.disconnect();
  });
  return timeline;
}
