import type { SVGProps } from "react";

/**
 * The Trust Score icon: a speedometer. A filled semicircle band split into three segments, and a needle pointing to the upper right.
 * (lucide's "Gauge" is an open ring with a needle, not this shape, so it is drawn here.) Sized and coloured like a lucide icon:
 * `className="h-4 w-4 text-teal-600"` (it draws in currentColor). Same shape as the mobile app's TrustScoreIcon.
 */
const CX = 12;
const CY = 16;
const OUTER = 10;
const INNER = 5.8;
const GAP_DEGREES = 3;

// A point on the semicircle: 180 degrees is the left end, 90 the top, 0 the right end.
const point = (radius: number, degrees: number): [number, number] => {
  const radians = (degrees * Math.PI) / 180;
  return [Number((CX + radius * Math.cos(radians)).toFixed(2)), Number((CY - radius * Math.sin(radians)).toFixed(2))];
};

// Three 60-degree segments, each trimmed a little on both sides so they read as separate blocks.
const SEGMENTS = [0, 1, 2].map((index) => {
  const from = 180 - index * 60 - GAP_DEGREES / 2;
  const to = 180 - (index + 1) * 60 + GAP_DEGREES / 2;
  const [ox1, oy1] = point(OUTER, from);
  const [ox2, oy2] = point(OUTER, to);
  const [ix1, iy1] = point(INNER, from);
  const [ix2, iy2] = point(INNER, to);
  return `M ${ox1} ${oy1} A ${OUTER} ${OUTER} 0 0 1 ${ox2} ${oy2} L ${ix2} ${iy2} A ${INNER} ${INNER} 0 0 0 ${ix1} ${iy1} Z`;
});

const [NEEDLE_X, NEEDLE_Y] = point(7.6, 45);

export function TrustScoreIcon({ className = "h-4 w-4", ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true" data-testid="trust-score-icon" {...props}>
      {SEGMENTS.map((d, index) => (
        <path key={index} d={d} />
      ))}
      <line x1={CX} y1={CY} x2={NEEDLE_X} y2={NEEDLE_Y} stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
      <circle cx={CX} cy={CY} r={2} />
    </svg>
  );
}
