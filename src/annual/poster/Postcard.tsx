import { tr } from "../../i18n";
import { forwardRef } from "react";
import type { PosterTheme } from "./Poster";
import snoopIcon from "../../assets/snoop-icon.png?inline";
import { SnoopCatFace } from "../../components/shared/SnoopCatFace";
import type { Story } from "./stories";
import { PostcardArt } from "./PostcardArt";

interface Props {
  story: Story;
  year: number;
  theme: PosterTheme;
  guessing: boolean;
  note: string;
  fontSize?: number;
}

function Postmark({ year }: { year: number }) {
  return (
    <svg className="pc-stamp" viewBox="0 0 130 102" aria-hidden="true" fill="none" stroke="currentColor">
      <g transform="rotate(-12 77 50)">
        <circle cx="77" cy="50" r="44" strokeWidth="2" />
        <circle cx="77" cy="50" r="39.5" strokeWidth="1.5" strokeDasharray="1 2" />
        <path d="M70 27h14m-7-7v14M48 38h58M48 62h58M63 71l-3 4m34-4 3 4" strokeWidth="1.6" />
        <text x="77" y="57" textAnchor="middle" fontFamily="Georgia,serif" fontWeight="bold" fontSize="20" stroke="none" fill="currentColor">{year}</text>
        <g transform="translate(77 75) scale(.115)">
          <SnoopCatFace outline="currentColor" outlineWidth={11} />
        </g>
      </g>
      {[40,48,56].map(y => <path key={y} d={`M2 ${y}q8-5 16 0t16 0 16 0`} strokeWidth="1.5" />)}
    </svg>
  );
}

export const Postcard = forwardRef<HTMLDivElement, Props>(function Postcard(
  { story, year, theme, guessing, note, fontSize }, ref
) {
  const quiz = guessing ? story.quiz : undefined;
  const [first, last] = quiz?.title ?? story.title;
  return (
    <div ref={ref} className={`postcard pc-${theme}`} style={{ fontSize }}>
      <div className="pc-picture">
        <PostcardArt id={story.id} theme={theme} />
        <div className="pc-edition">{year} <span /> {tr("年度手账")}</div>
        <h2 className="pc-title">
          <span className={first.startsWith(tr("「")) ? "pc-hang" : undefined}>{first}</span>
          <span>{last}</span>
        </h2>
      </div>
      {quiz ? (
        <div className="pc-question">
          <p>{quiz.question[0]}<br />{quiz.question[1]}</p>
          <div className="pc-choices">
            {quiz.choices.map((choice, i) => (
              <span key={choice} className={choice.length > 7 ? "pc-wide" : undefined}><b>{i + 1}</b>{choice}</span>
            ))}
          </div>
        </div>
      ) : (
        <div className="pc-result">
          <Postmark year={year} />
          <div className="pc-total">
            <strong className={story.value.length > 7 ? "pc-extra-long" : story.value.length > 5 ? "pc-long" : ""}>{story.value}</strong>{story.unit}
          </div>
          <p>{story.fact}</p>
        </div>
      )}
      <div className="pc-signature">
        <span><img src={snoopIcon} alt="" /> Snoop</span>
        <span>{quiz ? tr("选一个，等我揭晓") : note}</span>
      </div>
    </div>
  );
});
