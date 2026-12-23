import { useEffect, useRef, useState } from "react";
import { BookOpen } from "lucide-react";
import { tr } from "../i18n";
import Tooltip from "../components/shared/Tooltip";
import { holidayCodes, type Holiday } from "./calendar";
import { holidayCopy } from "./copy";
import { listenForHolidayKey } from "./shortcut";
import { PawPrint } from "../components/shared/SnoopCatFace";
import { HolidayCat } from "./HolidayHat";
import HolidayScene from "./HolidayScene";
import "./HolidayNote.css";

interface Props {
  holiday: Holiday;
  today: string;
  spaces?: number;
  onBack?: () => void;
  onCollect?: () => void;
}

export default function HolidayNote({ holiday, today, spaces, onBack, onCollect }: Props) {
  const card = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [opened, setOpened] = useState(false);
  const [collected, setCollected] = useState(false);
  const [motion] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)"));
  const [reduced, setReduced] = useState(motion.matches);
  useEffect(() => listenForHolidayKey(holiday, button.current!), [holiday]);

  useEffect(() => {
    const changed = () => setReduced(motion.matches);
    motion.addEventListener("change", changed);
    return () => motion.removeEventListener("change", changed);
  }, [motion]);
  const copy = holidayCopy(holiday, today, spaces);
  const action = !opened ? copy.action : reduced ? tr("重看开场") : copy.replay;

  function play() {
    if (!opened) {
      setOpened(true);
      if (onCollect) {
        onCollect();
        setCollected(true);
      }
    } else if (reduced) {
      setOpened(false);
    } else if (card.current) {
      // 同一帧复位所有 SVG 过渡和关键帧，保留按钮焦点。
      const node = card.current;
      node.classList.add("sn-rest");
      node.classList.remove("sn-open");
      void node.offsetWidth;
      node.classList.remove("sn-rest");
      node.classList.add("sn-open");
    }
  }

  return (
    <aside ref={card} className={`ov-panel ov-holiday sn-${holiday}${opened ? " sn-open" : ""}`}
      aria-label={`${tr("猫咪日记")} · ${copy.date}`}>
      <div className="sn-head">
        <span className="sn-emblem" aria-hidden>
          <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor"><PawPrint /></svg>
          {collected && (
            <svg className="sn-sticker" width="25" height="25" viewBox="-110 -110 220 220">
              <HolidayCat holiday={holiday} />
            </svg>
          )}
        </span>
        <h2>{tr("猫咪日记")}</h2>
        <span className="sn-date">{copy.date}</span>
        {onBack && (
          <Tooltip content={collected ? `${tr("已收下节日贴纸")} · ${tr("查看猫咪日记")}` : tr("查看猫咪日记")}>
            <button type="button" className="sn-book" aria-label={tr("查看猫咪日记")} onClick={onBack}>
              <BookOpen size={15} strokeWidth={1.75} aria-hidden />
            </button>
          </Tooltip>
        )}
      </div>
      <div className="sn-text" aria-live="polite" aria-atomic="true">
        <span aria-hidden={opened}>
          {copy.before[0].split(/([0-9][0-9,]*)/).map((part, i) => i % 2 ? <strong key={i}>{part}</strong> : part)}
          <br />{holiday === "home" ? <strong>{copy.before[1]}</strong> : copy.before[1]}
        </span>
        <span aria-hidden={!opened}><strong>{copy.after[0]}</strong><br />{copy.after[1]}</span>
      </div>
      <button ref={button} type="button" className="sn-ill" aria-label={action}
        aria-keyshortcuts={holidayCodes[holiday]} onClick={play}>
        <HolidayScene holiday={holiday} />
      </button>
    </aside>
  );
}
