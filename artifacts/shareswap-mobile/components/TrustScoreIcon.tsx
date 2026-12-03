import Svg, { Circle, Line, Path } from "react-native-svg";

/**
 * The Trust Score icon: a speedometer. A filled semicircle band split into three segments, and a needle pointing to the upper right.
 * (lucide's "Gauge" is an open ring with a needle, not this shape, so it is drawn here.) Same box as a Feather icon: pass the same size.
 */
interface TrustScoreIconProps {
  size?: number;
  color?: string;
  /** Accepted so it can stand in where a lucide icon is expected; the shape is filled, so it has no effect. */
  strokeWidth?: number;
}

const CX = 12;
const CY = 16;
const OUTER = 10;
const INNER = 5.8;
const GAP_DEGREES = 3;

// A point on the semicircle: 180 degrees is the left end, 90 the top, 0 the right end.
const point = (radius: number, degrees: number) => {
  const radians = (degrees * Math.PI) / 180;
  return `${(CX + radius * Math.cos(radians)).toFixed(2)} ${(CY - radius * Math.sin(radians)).toFixed(2)}`;
};

// Three 60-degree segments, each trimmed a little on both sides so they read as separate blocks.
const SEGMENTS = [0, 1, 2].map((index) => {
  const from = 180 - index * 60 - GAP_DEGREES / 2;
  const to = 180 - (index + 1) * 60 + GAP_DEGREES / 2;
  return `M ${point(OUTER, from)} A ${OUTER} ${OUTER} 0 0 1 ${point(OUTER, to)} L ${point(INNER, to)} A ${INNER} ${INNER} 0 0 0 ${point(INNER, from)} Z`;
});

const NEEDLE_TIP = point(7.6, 45).split(" ").map(Number);

export function TrustScoreIcon({ size = 20, color = "#0d9488" }: TrustScoreIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" testID="trust-score-icon">
      {SEGMENTS.map((d, index) => (
        <Path key={index} d={d} fill={color} />
      ))}
      <Line x1={CX} y1={CY} x2={NEEDLE_TIP[0]} y2={NEEDLE_TIP[1]} stroke={color} strokeWidth={2} strokeLinecap="round" />
      <Circle cx={CX} cy={CY} r={2} fill={color} />
    </Svg>
  );
}
