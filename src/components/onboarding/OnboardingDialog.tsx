import { tr } from "../../i18n";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, BarChart3, Filter, LayoutDashboard, Settings2, Sparkles, TimerReset } from "lucide-react";
import Modal, { ModalClose } from "../shared/Modal";

interface TourStep {
  target: string;
  title: string;
  body: string;
  icon: typeof Sparkles;
}

interface TargetRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function getTargetRect(selector: string): TargetRect | null {
  const target = document.querySelector<HTMLElement>(selector);
  if (!target) return null;
  const rect = target.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

export default function OnboardingDialog({
  preview,
  onComplete,
  onDismiss,
}: {
  preview: boolean;
  onComplete: () => void;
  onDismiss: () => void;
}) {
  const steps = useMemo<TourStep[]>(() => [
    {
      target: '[data-tour="sidebar-overview"]',
      title: tr("从侧栏开始"),
      body: tr("这里是 Snoop 的主导航。先从概览开始，之后可以随时切换到时间线、输入和规律。"),
      icon: LayoutDashboard,
    },
    {
      target: '[data-tour="time-range"]',
      title: tr("选择时间范围"),
      body: tr("用日、周、月切换观察尺度，左右箭头可以翻到相邻的时间段。"),
      icon: TimerReset,
    },
    {
      target: '[data-tour="app-filter"]',
      title: tr("按应用聚焦"),
      body: tr("只看某个应用时，从这里选择它。筛选会跟着你切换页面，方便继续下钻。"),
      icon: Filter,
    },
    {
      target: '[data-tour="overview-summary"]',
      title: tr("先看概览"),
      body: tr("概览把使用时长、活跃节奏和应用排行放在一起。点击图表中的时段，就能进入更细的时间线。"),
      icon: BarChart3,
    },
    {
      target: '[data-tour="sidebar-timeline"]',
      title: tr("深入时间线"),
      body: tr("时间线按应用展开每一天的活动，适合回看什么时候切换了窗口，哪里出现了长时间停顿。"),
      icon: TimerReset,
    },
    {
      target: '[data-tour="sidebar-input"]',
      title: tr("查看输入节奏"),
      body: tr("输入页会把键盘热力图、按键排行和鼠标活动放在一起。采集范围和隐私边界可以在设置里调整。"),
      icon: Settings2,
    },
  ], []);
  const [step, setStep] = useState(0);
  const [rect, setRect] = useState<TargetRect | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const current = steps[step];

  useLayoutEffect(() => {
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setRect(getTargetRect(current.target)));
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const observer = new ResizeObserver(update);
    observer.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      observer.disconnect();
    };
  }, [current.target]);

  function next() {
    if (step === steps.length - 1) onComplete();
    else setStep(value => value + 1);
  }

  function cardStyle() {
    const width = Math.min(360, window.innerWidth - 32);
    const height = cardRef.current?.offsetHeight ?? 230;
    const gap = 18;
    if (!rect) return { width, left: Math.max(16, (window.innerWidth - width) / 2), top: 80 };
    const right = rect.left + rect.width;
    const centered = rect.left + rect.width / 2 - width / 2;
    const left = Math.min(Math.max(16, centered), window.innerWidth - width - 16);
    const below = rect.top + rect.height + gap;
    const top = below + height <= window.innerHeight - 16 ? below : Math.max(16, rect.top - height - gap);
    if (rect.left < 230 && right < window.innerWidth * .42) {
      return { width, left: Math.min(right + gap, window.innerWidth - width - 16), top: Math.min(rect.top, window.innerHeight - height - 16) };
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
    <Modal className="onboarding-dialog" titleId="onboarding-title" descriptionId="onboarding-description" onDismiss={onDismiss}>
      {close => <div className="onboarding-tour">
        {spotlight && <div className="onboarding-spotlight" style={spotlight} aria-hidden />}
        <div className="onboarding-card" ref={cardRef} style={cardStyle()}>
          <header className="onboarding-card-head">
            <span className="onboarding-card-brand"><Sparkles size={15} />Snoop</span>
            <span className="onboarding-card-count">{tr("{0} / {1}", step + 1, steps.length)}</span>
            <ModalClose onClick={close} />
          </header>
          <div className="onboarding-card-body">
            <span className="onboarding-card-icon"><Icon size={22} /></span>
            <p className="onboarding-card-kicker">{preview ? tr("弹窗预览") : tr("快速导览")}</p>
            <h2 id="onboarding-title">{current.title}</h2>
            <p id="onboarding-description">{current.body}</p>
          </div>
          <footer className="onboarding-card-foot">
            <div className="onboarding-card-dots" aria-label={tr("导览进度")}>
              {steps.map((item, index) => <i key={item.target} data-active={index === step} />)}
            </div>
            <div className="onboarding-card-actions">
              {step > 0 && <button type="button" className="onboarding-back" onClick={() => setStep(value => value - 1)}>{tr("上一步")}</button>}
              <button type="button" className="modal-btn" data-action="primary" onClick={next}>
                {step === steps.length - 1 ? tr("开始探索") : tr("下一步")}<ArrowRight size={15} />
              </button>
            </div>
          </footer>
        </div>
      </div>}
    </Modal>
  );
}
