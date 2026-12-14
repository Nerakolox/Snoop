// 年报文案标记解析：{{n:…}} / {{em:…}} / {{app:<bundle_id>}}

import { type ReactNode } from "react";
import type { AnnualIcons } from "./types";
import { appInitial, appTint, fallbackAppName } from "./icons";

export interface MarkupContext {
  icons: AnnualIcons;
  names: Record<string, string>;
}

interface MarkupToken {
  type: "text" | "number" | "em" | "app";
  content: string;
}

export function parseMarkup(text: string): MarkupToken[] {
  const tokens: MarkupToken[] = [];
  let i = 0;

  while (i < text.length) {
    const openIdx = text.indexOf("{{", i);
    if (openIdx === -1) {
      tokens.push({ type: "text", content: text.substring(i) });
      break;
    }

    if (openIdx > i) {
      tokens.push({ type: "text", content: text.substring(i, openIdx) });
    }

    const closeIdx = text.indexOf("}}", openIdx + 2);
    if (closeIdx === -1) {
      tokens.push({ type: "text", content: text.substring(openIdx) });
      break;
    }

    const inner = text.substring(openIdx + 2, closeIdx);
    if (inner.startsWith("n:")) {
      tokens.push({ type: "number", content: inner.substring(2) });
    } else if (inner.startsWith("em:")) {
      tokens.push({ type: "em", content: inner.substring(3) });
    } else if (inner.startsWith("app:")) {
      tokens.push({ type: "app", content: inner.substring(4) });
    } else {
      tokens.push({ type: "text", content: text.substring(openIdx, closeIdx + 2) });
    }

    i = closeIdx + 2;
  }

  return tokens;
}

export function renderMarkup(text: string, ctx: MarkupContext): ReactNode {
  const tokens = parseMarkup(text);

  return tokens.map((token, idx) => {
    switch (token.type) {
      case "number":
        return (
          <span key={idx} className="annual-markup-num">
            {token.content}
          </span>
        );
      case "em":
        return <strong key={idx}>{token.content}</strong>;
      case "app": {
        const bundleId = token.content;
        const icon = ctx.icons[bundleId];
        const name = ctx.names[bundleId] ?? fallbackAppName(bundleId);

        return (
          <span key={idx} className="inline-app" title={name}>
            {icon ? (
              <img src={`data:image/png;base64,${icon}`} alt="" />
            ) : (
              <span
                className="ico-fallback"
                style={{ background: appTint(bundleId) }}
              >
                {appInitial(name)}
              </span>
            )}
            <span className="inline-app-name">{name}</span>
          </span>
        );
      }
      default:
        return token.content;
    }
  });
}

/** 多行文案按行拆开，方便逐句显现 */
export function splitLines(text: string): string[] {
  return text.split("\n").filter((line) => line.length > 0);
}
