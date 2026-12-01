/**
 * CVerse のロゴ（二重の軌道の上で、牡丹の中心から点がつながる図）。
 * 元の画像（Nico 作）をなぞった形。黒は文字色、色は配色の変数に合わせるので、暗い配色でも見える。
 * `animated` のときは読み込み中の印として、輪 → 中心 → 線 → 点 → 牡丹の線の順に現れる（styles.css の .mark--animated）。
 */
import type { CSSProperties } from "react";

const RINGS = [
  "M794 298A377 377 0 0 0 321 856",
  "M436 961A377 377 0 0 0 905 381",
  "M847 672A223 223 0 0 0 804 500",
  "M712 430A223 223 0 0 0 436 520",
  "M406 662A223 223 0 0 0 490 812",
  "M522 833A223 223 0 0 0 787 792",
];
const LINKS = ["M625 640L415 588", "M625 640L820 727", "M625 640L377 895"];
const HUB_LINK = "M625 640L842 335";
const NODES = [
  { cx: 415, cy: 588, r: 44, tone: "ink" },
  { cx: 820, cy: 727, r: 44, tone: "va" },
  { cx: 377, cy: 895, r: 52, tone: "wk" },
] as const;

/** 現れる順（animated のときの遅れの段）。 */
const step = (i: number) => ({ "--i": i }) as CSSProperties;

export function LogoMark({ size = 26, animated = false }: { size?: number; animated?: boolean }) {
  // 小さく描くと線が髪の毛になるので、32px 未満では太くする。
  const bold = size < 32;
  return (
    <svg
      className={`mark${animated ? " mark--animated" : ""}${bold ? " mark--bold" : ""}`}
      viewBox="213 220 820 820"
      width={size}
      height={size}
      aria-hidden="true"
    >
      {RINGS.map((d) => (
        <path key={d} className="mark__ring" d={d} pathLength={1} style={step(0)} />
      ))}
      {LINKS.map((d) => (
        <path key={d} className="mark__link" d={d} pathLength={1} style={step(2)} />
      ))}
      <path className="mark__link mark__link--hub" d={HUB_LINK} pathLength={1} style={step(4)} />
      <circle className="mark__node mark__node--hub" cx="625" cy="640" r="57" style={step(1)} />
      {NODES.map((n) => (
        <circle key={n.cx} className={`mark__node mark__node--${n.tone}`} cx={n.cx} cy={n.cy} r={n.r} style={step(3)} />
      ))}
      <circle className="mark__node mark__node--ink" cx="842" cy="335" r="47" style={step(5)} />
    </svg>
  );
}
