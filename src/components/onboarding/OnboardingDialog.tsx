import { tr } from "../../i18n";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, BarChart3, Filter, Sparkles, TimerReset } from "lucide-react";
import Modal, { ModalClose } from "../shared/Modal";
import { SnoopCatFace } from "../shared/SnoopCatFace";

interface TourStep {
  target?: string;
  title: string;
  body: string;
  icon?: typeof Sparkles;
}

interface TargetRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

// 时间范围、日期导航和应用筛选在同一行，用一个高亮框覆盖整组控件。
function getTargetRect(targets: Element[]): TargetRect | null {
  const rects = targets.map(target => target.getBoundingClientRect())
    .filter(r => r.width && r.height && r.bottom > 0 && r.top < window.innerHeight);
  if (!rects.length) return null;
  const left = Math.min(...rects.map(r => r.left));
  const top = Math.min(...rects.map(r => r.top));
  const right = Math.max(...rects.map(r => r.right));
  const bottom = Math.max(...rects.map(r => r.bottom));
  return { left, top, width: right - left, height: bottom - top };
}

export default function OnboardingDialog({
  mode,
  onDismiss,
}: {
  mode: "first" | "replay" | "preview";
  onDismiss: (completed: boolean) => void;
}) {
  const steps = useMemo<TourStep[]>(() => [
    {
      title: tr("欢迎使用 Snoop"),
      body: tr("Snoop 自动统计应用时长和键鼠活动，记录加密保存在本机。键盘只统计按键次数，不保存输入的文字。你可以随时在设置里暂停采集。"),
    },
    {
      target: '[data-tour="overview-summary"]',
      title: tr("时间花在哪里了？"),
      body: tr("概览会告诉你哪些应用用得最久、哪些时段最活跃。刚开始使用时，图表会随着记录增多逐渐丰富。"),
      icon: BarChart3,
    },
    {
      target: '[data-tour="time-range"], [data-tour="app-filter"]',
      title: tr("按时间和应用筛选"),
      body: tr("按日、周或月查看记录，用左右箭头翻到其他时段。想单独看某个应用，就在右侧的筛选框里选择它。"),
      icon: Filter,
    },
    {
      target: '[data-tour="sidebar-timeline"]',
      title: tr("回看一天的活动"),
      body: tr("时间线上每行代表一个应用，色块标出使用时段。想回看某个小时，也可以在日概览里点击对应的柱子。"),
      icon: TimerReset,
    },
  ], []);
  const [step, setStep] = useState(0);
  const [rect, setRect] = useState<TargetRect | null>(null);
  const [height, setHeight] = useState(0);
  const cardRef = useRef<HTMLDivElement>(null);
  const completed = useRef(false);
  const current = steps[step];

  useLayoutEffect(() => {
    const targets = current.target ? Array.from(document.querySelectorAll(current.target)) : [];
    const card = cardRef.current!;
    card.scrollTop = 0;
    // 退回第一步会移除「上一步」，将焦点留在卡片内以便继续用方向键导航。
    if (!card.contains(document.activeElement)) {
      card.querySelector<HTMLButtonElement>("[data-initial-focus]")?.focus({ preventScroll: true });
    }
    const update = () => {
      setRect(getTargetRect(targets));
      setHeight(card.offsetHeight);
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const observer = new ResizeObserver(update);
    observer.observe(card);
    targets.forEach(target => observer.observe(target));
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      observer.disconnect();
    };
  }, [current.target]);

  const lastStep = step === steps.length - 1;

  function cardStyle() {
    if (!rect) return { width: 380, left: "50%", top: "50%", translate: "-50% -50%" };
    const width = Math.min(380, window.innerWidth - 32);
    const gap = 18;
    const maxTop = window.innerHeight - height - 16;
    const right = rect.left + rect.width;
    const centered = rect.left + rect.width / 2 - width / 2;
    const left = Math.min(Math.max(16, centered), window.innerWidth - width - 16);
    const below = rect.top + rect.height + gap;
    const top = below <= maxTop ? below : Math.max(16, rect.top - height - gap);
    if (right + gap + width <= window.innerWidth - 16 && rect.left < 230) {
      return { width, left: right + gap, top: Math.max(16, Math.min(rect.top, maxTop)) };
    }
    return { width, left, top };
  }

  const Icon = current.icon;
  const spotlight = rect ? {
    left: rect.left - 8,
    top: rect.top - 8,
    width: rect.width + 16,
    height: rect.height + 16,
  } : undefined;

  return (
    <Modal className="onboarding-dialog" titleId="onboarding-title" descriptionId="onboarding-description"
      onDismiss={() => onDismiss(completed.current)}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "ArrowRight" && !lastStep) setStep(step + 1);
        else if (event.key === "ArrowLeft" && step > 0) setStep(step - 1);
        else return;
        event.preventDefault();
      }}>
      {close => <div className="onboarding-tour" data-dim={!spotlight || undefined}>
        {spotlight && <div className="onboarding-spotlight" style={spotlight} aria-hidden />}
        <div className="onboarding-card" ref={cardRef} style={cardStyle()}>
          <header className="onboarding-card-head">
            <span className="onboarding-card-brand"><Sparkles size={15} />Snoop</span>
            <span className="onboarding-card-count">{tr("{0} / {1}", step + 1, steps.length)}</span>
            {lastStep ? <ModalClose onClick={close} /> :
              <button type="button" className="onboarding-skip" onClick={close}>{tr("跳过引导")}</button>}
          </header>
          <div className="onboarding-card-body" aria-live="polite" aria-atomic="true">
            {Icon ? <span className="onboarding-card-icon"><Icon size={22} aria-hidden /></span> :
              <svg className="onboarding-cat" viewBox="-100 -94 200 184" aria-hidden>
                <SnoopCatFace gaze="downRight" outlineWidth={6} />
              </svg>}
            <p className="onboarding-card-kicker">{mode === "preview" ? tr("弹窗预览") : tr("快速导览")}</p>
            <h2 id="onboarding-title">{current.title}</h2>
            <p id="onboarding-description">{current.body}</p>
          </div>
          <footer className="onboarding-card-foot">
            <div className="onboarding-card-dots" aria-label={tr("导览进度")}>
              {steps.map((item, index) => <i key={item.title} data-active={index === step} />)}
            </div>
            <div className="onboarding-card-actions">
              {step > 0 && <button type="button" className="onboarding-back" onClick={() => setStep(value => value - 1)}>{tr("上一步")}</button>}
              <button type="button" className="modal-btn" data-action="primary" data-initial-focus
                onClick={() => {
                  if (!lastStep) return setStep(step + 1);
                  completed.current = true;
                  close();
                }}>
                {lastStep ? mode === "first" ? tr("开始探索") : tr("完成") : tr("下一步")}<ArrowRight size={15} />
              </button>
            </div>
          </footer>
        </div>
      </div>}
    </Modal>
  );
}
