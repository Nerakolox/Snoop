export function PawPrint() {
  return (
    <g transform="rotate(-14 12 12)">
      <ellipse cx="4" cy="10" rx="2.2" ry="3.2" transform="rotate(-26 4 10)" />
      <ellipse cx="9" cy="6" rx="2.25" ry="3.35" />
      <ellipse cx="15" cy="6" rx="2.25" ry="3.35" />
      <ellipse cx="20" cy="10" rx="2.2" ry="3.2" transform="rotate(26 20 10)" />
      <path d="M5 18C5 15 9 10 12 10S19 15 19 18C19 23 14 20 12 20S5 23 5 18Z" />
    </g>
  );
}

interface Props {
  expression?: "awake" | "sleeping" | "drowsy" | "surprised";
  gaze?: "left" | "right" | "downRight";
  outline?: string;
  outlineWidth?: number;
  coveredEar?: boolean;
}

export function SnoopCatOutline({ outline, outlineWidth, coveredEar }: Pick<Props, "outline" | "outlineWidth" | "coveredEar">) {
  const ear = coveredEar ? "Q72-78 90-8" : "Q0-62 32-54L76-82Q86-88 87-77L90-8";
  return (
    <>
      <path fill="#FBEED7" stroke={outline} strokeWidth={outlineWidth}
        d={`M-90-8L-87-77Q-86-88-76-82L-32-54${ear}C107 55 65 77 0 77S-107 55-90-8Z`} />
      <path fill="#FEBFAF" d="M-76-64L-47-47Q-64-42-78-29Z" />
      {!coveredEar && <path fill="#FEBFAF" d="M76-64L47-47Q64-42 78-29Z" />}
    </>
  );
}

/** 以脸部为原点，与 icon.svg 同比例。外层控制场景中的位置、大小和歪头角度。 */
export function SnoopCatFace({
  expression = "awake", gaze = "left", outline = "#49323a", outlineWidth = 4, coveredEar,
}: Props) {
  const surprised = expression === "surprised";
  const pupilX = surprised ? 0 : gaze === "left" ? -7 : 7;
  const pupilY = surprised ? 8 : gaze === "downRight" ? 14 : 2;
  return (
    <g stroke="none" strokeLinecap="round" strokeLinejoin="round">
      <SnoopCatOutline outline={outline} outlineWidth={outlineWidth} coveredEar={coveredEar} />
      {[-36, 36].map(x => (
        <g key={x} transform={`translate(${x} 0)`}>
          {expression === "sleeping" ? (
            <path d="M-18 6Q0 24 18 6" stroke="#342418" strokeWidth="8" fill="none" />
          ) : expression === "drowsy" ? (
            <>
              <path d="M-26 3H26A26 26 0 0 1-26 3" fill="#FFF" />
              <path d="M-21 3H7A14 14 0 0 1-21 3" fill="#342418" />
              <path d="M-26 3H26" stroke="#342418" strokeWidth="6" />
            </>
          ) : (
            <>
              <circle fill="#FFF" cy="8" r={surprised ? 31 : 26} />
              <ellipse fill="#342418" cx={pupilX} cy={pupilY} rx={surprised ? 10 : 14} ry={surprised ? 11 : 15} />
            </>
          )}
        </g>
      ))}
      <path fill="#FEBFAF" d="M-9 29Q0 26 9 29Q12 30 9 33L3 39Q0 42-3 39L-9 33Q-12 30-9 29Z" />
      {surprised && <ellipse cy="54" rx="10" ry="12" fill="#342418" />}
    </g>
  );
}
