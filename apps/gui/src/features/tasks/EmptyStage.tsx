// An empty board column: a drawn record for its stage (in its sleeve · on the turntable · filed away)
// and one line saying what lands there. Calm idle motion: the record peeks out, turns, catches light.
import { useTranslation } from "react-i18next";

const GROOVES = [33, 30.3, 27.6, 24.9, 22.2, 19.5];

function Grooves() {
  return (
    <>
      {GROOVES.map((r) => (
        <circle key={r} className="groove" r={r} />
      ))}
    </>
  );
}

/** 待开始: a record half out of its sleeve, waiting. */
function Queued() {
  return (
    <svg className="art" aria-hidden viewBox="0 0 220 138">
      <g transform="rotate(-11 112 77)">
        <g className="peek">
          <path className="mid" d="M93 29Q93 26 98 26H160Q163 26 163 30V95H93Z" />
          <circle className="disc" cx="128" cy="62" r="37" />
          <g transform="translate(128 62)">
            <Grooves />
            <circle className="light" r="11" />
            <circle className="shade" r="2" />
          </g>
        </g>
        <rect className="mid" x="54" y="41" width="82" height="75" rx="3" />
        <path className="light" d="M56 40h76q4 0 4 4v67q0 3-4 3H56q-4 0-4-4V44q0-4 4-4Z" />
        <circle className="mid" cx="101" cy="66" r="12" />
        <g className="texture ink-hover">
          <path d="M60 95Q80 88 95 70Q106 57 126 52M60 99Q82 92 99 73Q111 60 127 56M60 103Q84 96 103 76Q115 64 127 61M61 107Q87 100 106 80Q117 69 127 66" />
        </g>
        <path className="soft-line" d="M61 49h10m-10 4h5" />
      </g>
    </svg>
  );
}

/** 进行中: the record turning on the deck, the arm down. */
function Active() {
  return (
    <svg className="art" aria-hidden viewBox="0 0 220 138">
      <g transform="translate(111 78) rotate(-10) scale(1 .78)">
        <path className="shade" d="M-59-43H55Q62-43 62-37V38Q62 46 55 46H-59Q-67 46-67 38V-36Q-67-43-59-43Z" />
        <rect className="mid" x="-67" y="-48" width="129" height="87" rx="7" />
        <g transform="translate(-14 -6)">
          <circle className="disc" r="37" />
          <Grooves />
          <g className="spin">
            <path
              className="texture ink-hover"
              d="M-31-7A32 32 0 0 1-17-27M-27-6A28 28 0 0 1-16-23M21 19A28 28 0 0 1 8 27M24 22A32 32 0 0 1 8 31"
            />
            <circle className="light" r="11" />
            <path className="texture" d="M-6-5q5-3 10 0m-10 2q4-2 7-1" />
            <circle className="shade" r="1.8" />
          </g>
        </g>
        <circle className="shade" cx="43" cy="-30" r="7" />
        <circle className="light" cx="43" cy="-30" r="3.4" />
        <path className="tonearm" d="M43-30L41 1Q40 6 35 8L20 13" />
        <path className="light" d="M22 9l4 5-13 8-4-6Z" />
        <circle className="shade" cx="49" cy="25" r="3" />
        <circle className="light" cx="-55" cy="26" r="2.6" />
      </g>
    </svg>
  );
}

/** 已完成: records filed in their crate. */
function Done() {
  return (
    <svg className="art" aria-hidden viewBox="0 0 220 138">
      <path className="shade" d="M45 77L97 61 170 66 178 94 124 116 51 110Z" />
      <path className="mid" d="M72 86L69 46Q68 42 73 41L143 23Q147 23 148 27L154 77Z" />
      <path className="light" d="M67 91L61 48Q60 44 65 43L133 29Q138 28 139 33L146 84Z" />
      <path className="shade" d="M63 96L55 53Q54 49 59 48L124 36Q129 35 130 40L139 89Z" />
      <path className="light" d="M59 101L48 58Q47 54 52 53L117 44Q121 43 122 47L134 90Z" />
      <path className="mid" d="M73 88Q70 62 94 57Q111 54 120 72L124 84Z" />
      <g className="sheen">
        <path className="texture ink-hover" d="M78 76q3-12 15-15m-12 19q2-12 15-16m-12 19q3-12 13-15" />
      </g>
      <path className="mid" d="M45 77L117 82 125 115 54 109Q52 109 51 106Z" />
      <path className="shade" d="M117 82L172 64 178 94Q179 97 175 99L125 116Z" />
      <path className="texture" d="M51 85l68 5m-66 5 68 5m5-12 45-15m-43 25 44-15" />
      <path className="light" d="M72 91l21 2 1 5-21-2Z" />
    </svg>
  );
}

/** Each stage's art and its line (`tasks:empty.<status>`). */
const STAGES = [
  { Art: Queued, status: "todo" },
  { Art: Active, status: "doing" },
  { Art: Done, status: "done" },
] as const;

export function EmptyStage({ stage }: { stage: number }) {
  const { t } = useTranslation("tasks");
  const { Art, status } = STAGES[stage];
  const text = t(`empty.${status}`);
  return (
    <div className="stage-empty" style={{ "--delay": `${stage * 65}ms` } as React.CSSProperties}>
      <div className="stage-empty-in">
        <Art />
        <p>{text}</p>
      </div>
    </div>
  );
}
