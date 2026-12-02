import { memo } from 'react';

// 바탕 재질: 햇빛 얼룩 + 흐린 나뭇잎 그림자 두 겹 + 입자 (design/home/home.html 과 같은 모양, 고정 시드)
type Leaf = { d: string; transform?: string; branch?: boolean; w?: number };

function makeLeaves(): { far: Leaf[]; near: Leaf[] } {
  let s = 7;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const branch = (out: Leaf[], x0: number, y0: number, cx: number, cy: number, x1: number, y1: number, n: number, size: number) => {
    out.push({ d: `M${x0} ${y0} Q${cx} ${cy} ${x1} ${y1}`, branch: true, w: size / 9 });
    for (let i = 1; i <= n; i++) {
      const t = i / (n + 1);
      const u = 1 - t;
      const x = u * u * x0 + 2 * u * t * cx + t * t * x1;
      const y = u * u * y0 + 2 * u * t * cy + t * t * y1;
      const dx = 2 * u * (cx - x0) + 2 * t * (x1 - cx);
      const dy = 2 * u * (cy - y0) + 2 * t * (y1 - cy);
      const ang = (Math.atan2(dy, dx) * 180) / Math.PI + (i % 2 ? 1 : -1) * (35 + rnd() * 25);
      const len = size * (0.6 + rnd() * 0.6) * (1 - t * 0.35);
      const w = len * (0.2 + rnd() * 0.08);
      out.push({ d: `M0 0 Q${len * 0.5} ${-w} ${len} 0 Q${len * 0.5} ${w} 0 0Z`, transform: `translate(${x} ${y}) rotate(${ang})` });
    }
  };
  const far: Leaf[] = [];
  const near: Leaf[] = [];
  branch(far, -80, 40, 300, 120, 620, 470, 16, 95);
  branch(far, 1280, 620, 1000, 520, 760, 880, 10, 85);
  branch(near, 1260, -40, 1010, 160, 940, 560, 14, 110);
  branch(near, -60, 520, 120, 600, 260, 900, 7, 80);
  return { far, near };
}

const LEAVES = makeLeaves();

const Group = ({ items, className }: { items: Leaf[]; className: string }) => (
  <g className={className}>
    {items.map((l, i) =>
      l.branch ? (
        <path key={i} d={l.d} fill="none" stroke="var(--leaf)" strokeWidth={l.w} />
      ) : (
        <path key={i} d={l.d} transform={l.transform} fill="var(--leaf)" />
      ),
    )}
  </g>
);

export const Backdrop = memo(function Backdrop() {
  return (
    <div className="backdrop" aria-hidden="true">
      <svg className="leaves" viewBox="0 0 1200 900" preserveAspectRatio="xMidYMid slice">
        <Group items={LEAVES.far} className="far" />
        <Group items={LEAVES.near} className="near" />
      </svg>
      <div className="sun" />
      <div className="grain" />
    </div>
  );
});
