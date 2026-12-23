import type { Holiday } from "./calendar";
import type { ComponentProps } from "react";
import { SnoopCatFace } from "../components/shared/SnoopCatFace";

export function HolidayCat({ holiday, expression }: {
  holiday: Holiday;
  expression?: ComponentProps<typeof SnoopCatFace>["expression"];
}) {
  return (
    <g transform={holiday === "home" ? "rotate(-8)" : "translate(0 20) scale(.86) rotate(-6)"}>
      <SnoopCatFace expression={expression} outlineWidth={8} coveredEar={holiday === "snow"} />
      <HolidayHat holiday={holiday} />
    </g>
  );
}

export function Star() {
  return (
    <>
      <path d="M0-17 5-6 17-5 8 3 10 15 0 9-10 15-8 3-17-5-5-6Z" fill="#ffdf76" stroke="#d28640" strokeWidth="2" strokeLinejoin="round" />
      <path d="M0-12 2-3 11-3 1 0-2 7-2 0-9-3-2-3Z" fill="#fff6bf" />
    </>
  );
}

// 与 SnoopCatFace 共用以脸部中心为原点的坐标，随猫头一起转动。
export function HolidayHat({ holiday }: { holiday: Holiday }) {
  if (holiday === "snow") {
    return (
      <g stroke="#673747" strokeWidth="4.6" strokeLinejoin="round">
        <path d="M-47-54C-34-88 2-124 43-118C82-113 100-88 114-54Q111-44 102-42Q91-48 78-51L76-38Q15-68-47-54Z" fill="#eb4b46" />
        <path d="M37-116C79-111 91-94 111-55L103-45Q89-52 75-54L76-42 44-54Q67-92 37-116Z" fill="#c6313a" stroke="none" />
        <path d="M60-84Q75-78 79-55" fill="none" />
        <path d="M-21-81Q-5-102 14-105" fill="none" stroke="#ff8876" strokeWidth="5" />
        <path d="M-50-70C-14-82 48-76 80-53C96-43 86-17 70-24Q14-52-43-40C-63-34-67-63-50-70Z" fill="#fff0db" />
        <path d="M-50-67C-12-80 44-71 79-51Q89-45 83-36Q29-65-48-49Q-59-45-57-56Q-56-64-50-67Z" stroke="none" fill="#fffdf1" />
        <g className="sn-pom">
          <circle cx="109" cy="-42" r="19" fill="#ffecd9" />
          <circle cx="106" cy="-46" r="14" fill="#fffdf1" stroke="none" />
        </g>
      </g>
    );
  }
  if (holiday === "year") {
    return (
      <g className="sn-party">
        <path d="M-40-53 3-121 38-53Q-1-42-40-53Z" fill="#ffcf64" stroke="#684466" strokeWidth="4" strokeLinejoin="round" />
        <path d="M-23-77 16-94 22-80-33-63Z" fill="#fa796d" />
        <g transform="translate(3 -122) scale(.81)">
          <Star />
        </g>
      </g>
    );
  }
  return (
    <g transform="translate(64 -50) rotate(14)" stroke="#88363e" strokeWidth="3">
      {[0, 72, 144, 216, 288].map(angle => (
        <ellipse key={angle} cy="-13" rx="11" ry="12" fill="#e74a43" transform={`rotate(${angle})`} />
      ))}
      <circle r="8" fill="#ffdc6a" />
    </g>
  );
}
