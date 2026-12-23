import type { ReactNode } from "react";
import type { NavKey } from "../Sidebar";

// 统一在 20px 网格上绘制。较小的实心细节不跟随轮廓加粗。
const artwork: Record<NavKey, ReactNode> = {
  overview: (
    <>
      <rect className="sidebar-icon-fill" x="2.25" y="2.25" width="6.25" height="9" rx="1.8" />
      <rect x="11.5" y="2.25" width="6.25" height="5.25" rx="1.8" />
      <rect x="2.25" y="14.25" width="6.25" height="3.5" rx="1.6" />
      <rect className="sidebar-icon-fill" x="11.5" y="10.5" width="6.25" height="7.25" rx="1.8" />
    </>
  ),
  timeline: (
    <>
      <circle className="sidebar-icon-tint" cx="10" cy="10" r="8" stroke="none" />
      <path d="M10 2a8 8 0 1 1-8 8M10 5.5V10l3.25 2" />
      <path strokeWidth="2" d="M3.07 6h.01M6 3.07h.01" />
    </>
  ),
  websites: (
    <>
      <circle className="sidebar-icon-tint" cx="10" cy="10" r="7.75" />
      <ellipse cx="10" cy="10" rx="3.35" ry="7.75" />
      <path d="M3 6.75h14M3 13.25h14" />
    </>
  ),
  input: (
    <>
      <rect className="sidebar-icon-tint" x="1.5" y="4" width="17" height="12" rx="3" />
      <path strokeWidth="2" d="M5 8.25h.01M8.33 8.25h.01M11.67 8.25h.01M15 8.25h.01" />
      <path d="M6.75 12h6.5" />
    </>
  ),
  patterns: (
    <>
      <rect x="2.25" y="9" width="3.25" height="8" rx="1.6" />
      <rect className="sidebar-icon-fill" x="8.375" y="2.5" width="3.25" height="14.5" rx="1.6" />
      <rect x="14.5" y="6" width="3.25" height="11" rx="1.6" />
    </>
  ),
  report: (
    <>
      <rect x="3" y="2" width="14" height="16" rx="2.8" />
      <path className="sidebar-icon-fill" d="M6.75 2v16H5.8A2.8 2.8 0 0 1 3 15.2V4.8A2.8 2.8 0 0 1 5.8 2Z" />
      <path d="M9.75 6.75H14M9.75 10h2.75" />
    </>
  ),
  dev: (
    <>
      <ellipse className="sidebar-icon-tint" cx="10" cy="5" rx="7" ry="3" />
      <path d="M3 5v10a7 3 0 0 0 14 0V5M3 10a7 3 0 0 0 14 0" />
    </>
  ),
  "popup-preview": (
    <>
      <rect className="sidebar-icon-tint" x="2" y="3" width="13" height="11.5" rx="2.5" />
      <path d="M2 6.75h13M6 17.5h9a3 3 0 0 0 3-3V8" />
    </>
  ),
  "keymap-test": (
    <>
      <rect className="sidebar-icon-tint" x="2.25" y="2.25" width="15.5" height="15.5" rx="3.75" />
      <path d="M13.75 6.5v4.75h-7.5m2.5-2.5-2.5 2.5 2.5 2.5" />
    </>
  ),
  ai: (
    <>
      <path className="sidebar-icon-tint" d="M8.5 4.25Q9.5 10.5 15.75 11.5Q9.5 12.5 8.5 18.75Q7.5 12.5 1.25 11.5Q7.5 10.5 8.5 4.25Z" />
      <path d="M15.75 1.75v5M13.25 4.25h5" />
    </>
  ),
  settings: (
    <>
      <path d="M2 6h2.5m5 0H18M2 14h8.5m5 0H18" />
      <circle className="sidebar-icon-tint" cx="7" cy="6" r="2.5" />
      <circle className="sidebar-icon-tint" cx="13" cy="14" r="2.5" />
    </>
  ),
};

export default function SidebarIcon({ name }: { name: NavKey }) {
  return (
    <svg
      className="sidebar-item-icon"
      aria-hidden
      width="20" height="20" viewBox="0 0 20 20"
      fill="none" stroke="currentColor" strokeWidth="1.6"
      strokeLinecap="round" strokeLinejoin="round"
    >
      {artwork[name]}
    </svg>
  );
}
