import { useLayoutEffect, useRef, useState } from "react";
import { getLocale } from "../../i18n";
import "./LocaleText.css";

export default function LocaleText({ children }: { children: string }) {
  const locale = getLocale();
  const last = useRef({ locale, text: children });
  const incoming = useRef<HTMLSpanElement>(null);
  const [leaving, setLeaving] = useState<typeof last.current>();

  useLayoutEffect(() => {
    const previous = last.current;
    last.current = { locale, text: children };
    if (previous.locale !== locale && previous.text !== children
      && localStorage.getItem("page_transition_enabled") !== "false") {
      setLeaving(previous);
    } else {
      setLeaving(undefined);
    }
  }, [locale, children]);

  useLayoutEffect(() => {
    if (!leaving) return;
    const frame = requestAnimationFrame(() => {
      const animation = incoming.current?.getAnimations()[0];
      const clear = () => setLeaving(value => value === leaving ? undefined : value);
      if (animation) void animation.finished.then(clear, clear);
      else clear();
    });
    return () => cancelAnimationFrame(frame);
  }, [leaving]);

  return (
    <span className="locale-text">
      {leaving && <span key={`old-${leaving.locale}`} lang={leaving.locale} aria-hidden>{leaving.text}</span>}
      <span key={locale} ref={incoming}>{children}</span>
    </span>
  );
}
