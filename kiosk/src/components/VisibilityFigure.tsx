// "Can MIRA see you?" — a schematic stick figure with exactly 12 joint dots
// (COCO 5-16: shoulders, elbows, wrists, hips, knees, ankles). Mirror view: the
// patient's left side is on the left of the screen, as in a mirror.
// Visible = green FILLED dot with a check; not visible = red HOLLOW dot with a
// cross; unknown = grey dashed dot. Shape and mark carry the meaning too, never
// colour alone. Guidance only: it never blocks anything.

import { JOINTS, jointState, type Joint, type JointVisibility } from '../identity/visibility';

const POINTS: Record<Joint, [number, number]> = {
  L_SHOULDER: [34, 40], R_SHOULDER: [66, 40],
  L_ELBOW: [24, 64], R_ELBOW: [76, 64],
  L_WRIST: [17, 88], R_WRIST: [83, 88],
  L_HIP: [40, 90], R_HIP: [60, 90],
  L_KNEE: [38, 120], R_KNEE: [62, 120],
  L_ANKLE: [36, 150], R_ANKLE: [64, 150],
};

const BONES: [Joint, Joint][] = [
  ['L_SHOULDER', 'R_SHOULDER'], ['L_SHOULDER', 'L_ELBOW'], ['L_ELBOW', 'L_WRIST'],
  ['R_SHOULDER', 'R_ELBOW'], ['R_ELBOW', 'R_WRIST'], ['L_SHOULDER', 'L_HIP'], ['R_SHOULDER', 'R_HIP'],
  ['L_HIP', 'R_HIP'], ['L_HIP', 'L_KNEE'], ['L_KNEE', 'L_ANKLE'], ['R_HIP', 'R_KNEE'], ['R_KNEE', 'R_ANKLE'],
];

const NAMES: Record<Joint, string> = {
  L_SHOULDER: 'left shoulder', R_SHOULDER: 'right shoulder', L_ELBOW: 'left elbow', R_ELBOW: 'right elbow',
  L_WRIST: 'left hand', R_WRIST: 'right hand', L_HIP: 'left hip', R_HIP: 'right hip',
  L_KNEE: 'left knee', R_KNEE: 'right knee', L_ANKLE: 'left foot', R_ANKLE: 'right foot',
};

interface Props {
  visibility: JointVisibility | null; // null = unknown (grey)
  size?: 'large' | 'small';
  className?: string;
}

export function VisibilityFigure({ visibility, size = 'large', className }: Props) {
  const seen = visibility ? JOINTS.filter((j) => visibility[j]).length : 0;
  const missing = visibility ? JOINTS.filter((j) => !visibility[j]).map((j) => NAMES[j]) : [];
  const label = !visibility
    ? 'Body visibility unknown'
    : missing.length === 0
      ? 'MIRA can see all 12 body points'
      : `MIRA can see ${seen} of 12 body points. Not visible: ${missing.join(', ')}.`;
  const r = size === 'large' ? 5.2 : 6.5;
  return (
    <svg className={`vis-figure vis-figure-${size} ${className ?? ''}`} viewBox="0 0 100 162" role="img" aria-label={label}>
      <circle className="vis-head" cx="50" cy="17" r="10" />
      <line className="vis-bone" x1="50" y1="27" x2="50" y2="40" />
      {BONES.map(([a, b]) => (
        <line key={`${a}-${b}`} className="vis-bone" x1={POINTS[a][0]} y1={POINTS[a][1]} x2={POINTS[b][0]} y2={POINTS[b][1]} />
      ))}
      {JOINTS.map((joint) => {
        const [x, y] = POINTS[joint];
        const state = jointState(visibility, joint);
        const m = r * 0.5;
        return (
          <g key={joint} className={`vis-joint vis-joint-${state}`} data-joint={joint} data-state={state}>
            <circle cx={x} cy={y} r={r} />
            {size === 'large' && state === 'visible' ? (
              <path className="vis-mark" d={`M${x - m} ${y}l${m * 0.7} ${m * 0.7}l${m * 1.3} -${m * 1.4}`} />
            ) : null}
            {size === 'large' && state === 'hidden' ? (
              <path className="vis-mark" d={`M${x - m * 0.8} ${y - m * 0.8}l${m * 1.6} ${m * 1.6}M${x + m * 0.8} ${y - m * 0.8}l-${m * 1.6} ${m * 1.6}`} />
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
