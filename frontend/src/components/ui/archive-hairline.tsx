"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export interface ArchiveHairlineProps {
  className?: string;
  /** Surface fill used for opaque occlusion plates so rear lines stay hidden cleanly. */
  surface?: "white" | "sand" | "warm-sand";
  /** Enable subtle pointer-driven isometric folio lift. Respects prefers-reduced-motion. */
  interactive?: boolean;
  /** Accessible label for the illustration. */
  label?: string;
}

interface FolioSpec {
  id: number;
  tabX: number;
  restLean: number;
  restLift: number;
  punchIndex: number;
  hasAperture: boolean;
}

const FOLIO_COUNT = 5;
const CARD_W = 86;
const CARD_H = 54;
const GAP = 16;
const TAB_W = 24;
const TAB_H = 7;
const CARD_THICK = 1.6;
const REST_FOCUS = 2;

const FOLIOS: readonly FolioSpec[] = [
  { id: 0, tabX: 8, restLean: -13, restLift: 0, punchIndex: 0, hasAperture: false },
  { id: 1, tabX: 32, restLean: -11, restLift: 2, punchIndex: 1, hasAperture: true },
  { id: 2, tabX: 54, restLean: -8, restLift: 7, punchIndex: 2, hasAperture: true },
  { id: 3, tabX: 16, restLean: -11, restLift: 2, punchIndex: 3, hasAperture: false },
  { id: 4, tabX: 44, restLean: -13, restLift: 0, punchIndex: 4, hasAperture: true },
];

const COS45 = Math.SQRT1_2;
const SIN45 = Math.SQRT1_2;
const SCALE = 1.52;
const OX = 132;
const OY = 138;

type Pt = [number, number];

function project(x: number, y: number, z: number): Pt {
  const rx = (x - y) * COS45;
  const ry = (x + y) * SIN45 * 0.5 - z;
  return [OX + rx * SCALE, OY + ry * SCALE];
}

function fmt(n: number): string {
  return n.toFixed(1);
}

/** Build a filleted closed polygon path in 2D card space, then project each point to isometric screen space. */
function filletPath(points: Pt[], radii: number[], mapPt: (u: number, v: number) => Pt): string {
  const n = points.length;
  const cmds: string[] = [];

  for (let i = 0; i < n; i++) {
    const prev = points[(i - 1 + n) % n];
    const curr = points[i];
    const next = points[(i + 1) % n];
    const r = radii[i] ?? 0;

    const v1x = prev[0] - curr[0];
    const v1y = prev[1] - curr[1];
    const v2x = next[0] - curr[0];
    const v2y = next[1] - curr[1];
    const len1 = Math.hypot(v1x, v1y) || 1;
    const len2 = Math.hypot(v2x, v2y) || 1;
    const clampedR = Math.min(r, len1 * 0.42, len2 * 0.42);

    const pStart = mapPt(
      curr[0] + (v1x / len1) * clampedR,
      curr[1] + (v1y / len1) * clampedR,
    );
    const pCtrl = mapPt(curr[0], curr[1]);
    const pEnd = mapPt(
      curr[0] + (v2x / len2) * clampedR,
      curr[1] + (v2y / len2) * clampedR,
    );

    if (i === 0) {
      cmds.push(`M${fmt(pStart[0])} ${fmt(pStart[1])}`);
    } else {
      cmds.push(`L${fmt(pStart[0])} ${fmt(pStart[1])}`);
    }
    if (clampedR > 0.1) {
      cmds.push(`Q${fmt(pCtrl[0])} ${fmt(pCtrl[1])} ${fmt(pEnd[0])} ${fmt(pEnd[1])}`);
    }
  }
  cmds.push("Z");
  return cmds.join(" ");
}

function linePath(a: Pt, b: Pt): string {
  return `M${fmt(a[0])} ${fmt(a[1])} L${fmt(b[0])} ${fmt(b[1])}`;
}

function roundedRectRing(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number,
  z: number,
): string {
  const pts: Pt[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  return filletPath(pts, [r, r, r, r], (u, v) => project(u, v, z));
}

function folioOutline(tabX: number): { pts: Pt[]; radii: number[] } {
  return {
    pts: [
      [0, 0],
      [CARD_W, 0],
      [CARD_W, CARD_H],
      [tabX + TAB_W, CARD_H],
      [tabX + TAB_W, CARD_H + TAB_H],
      [tabX, CARD_H + TAB_H],
      [tabX, CARD_H],
      [0, CARD_H],
    ],
    radii: [2, 2, 3.2, 1.8, 2.4, 2.4, 1.8, 3.2],
  };
}

interface FolioPose {
  back: string;
  face: string;
  headerRule: string;
  bodyRules: string;
  aperture: string | null;
  punches: Pt[];
}

function computeFolioPose(spec: FolioSpec, leanDeg: number, lift: number): FolioPose {
  const yb = spec.id * GAP;
  const rad = (leanDeg * Math.PI) / 180;
  const s = Math.sin(rad);
  const c = Math.cos(rad);

  const frontPt = (u: number, v: number): Pt =>
    project(u, yb + v * s, v * c + lift);
  const backPt = (u: number, v: number): Pt =>
    project(u, yb + v * s - CARD_THICK * c, v * c + CARD_THICK * s + lift);

  const { pts, radii } = folioOutline(spec.tabX);
  const face = filletPath(pts, radii, frontPt);
  const back = filletPath(pts, radii, backPt);

  const headerRule = linePath(frontPt(7, CARD_H - 11), frontPt(CARD_W - 7, CARD_H - 11));
  const bodyRules = [CARD_H - 19, CARD_H - 27, CARD_H - 35]
    .map((v) => linePath(frontPt(7, v), frontPt(CARD_W - 34, v)))
    .join(" ");

  const aperture = spec.hasAperture
    ? filletPath(
        [
          [CARD_W - 28, CARD_H - 37],
          [CARD_W - 8, CARD_H - 37],
          [CARD_W - 8, CARD_H - 17],
          [CARD_W - 28, CARD_H - 17],
        ],
        [2, 2, 2, 2],
        frontPt,
      )
    : null;

  const punches: Pt[] = [];
  for (let k = 0; k < 5; k++) {
    punches.push(
      frontPt(spec.tabX + 4.4 + k * 3.8, CARD_H + TAB_H * 0.52),
    );
  }

  return { back, face, headerRule, bodyRules, aperture, punches };
}

/** Static rest-band hit testing (Rule 01: hit areas never move). */
function buildRestHitTester() {
  const topCenter = (i: number): Pt => {
    const spec = FOLIOS[i];
    const rad = (spec.restLean * Math.PI) / 180;
    return project(
      CARD_W / 2,
      i * GAP + CARD_H * Math.sin(rad),
      CARD_H * Math.cos(rad) + spec.restLift,
    );
  };

  const centers = FOLIOS.map((_, i) => topCenter(i));

  return (sx: number, sy: number): number => {
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < centers.length; i++) {
      const [cx, cy] = centers[i];
      const dx = sx - cx;
      const dy = sy - cy;
      // Oblique band tolerance around each folio's resting top edge
      if (Math.abs(dx) <= 78 && Math.abs(dy) <= 44) {
        const dist = Math.hypot(dx * 0.45, dy);
        if (dist < bestDist) {
          bestDist = dist;
          best = i;
        }
      }
    }
    return best;
  };
}

const SURFACE_FILL: Record<NonNullable<ArchiveHairlineProps["surface"]>, string> = {
  white: "var(--white)",
  sand: "var(--sand-light)",
  "warm-sand": "var(--warm-sand)",
};

export function ArchiveHairline({
  className,
  surface = "white",
  interactive = true,
  label = "Isometric archive folio illustration",
}: ArchiveHairlineProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  const [kinematics, setKinematics] = useState(() =>
    FOLIOS.map((f) => ({ lean: f.restLean, lift: f.restLift })),
  );

  const currentRef = useRef(
    FOLIOS.map((f) => ({ lean: f.restLean, lift: f.restLift })),
  );
  const targetRef = useRef(
    FOLIOS.map((f) => ({ lean: f.restLean, lift: f.restLift })),
  );
  const rafRef = useRef<number | null>(null);

  const hitTest = useMemo(() => buildRestHitTester(), []);

  const trayPaths = useMemo(() => {
    const x0 = -7;
    const x1 = CARD_W + 7;
    const y0 = -10;
    const y1 = (FOLIO_COUNT - 1) * GAP + 12;
    const wallH = 16;

    const base = roundedRectRing(x0, y0, x1, y1, 6, 0);
    const rim = roundedRectRing(x0, y0, x1, y1, 6, wallH);
    const innerRim = roundedRectRing(x0 + 3, y0 + 3, x1 - 3, y1 - 3, 4, wallH);

    // Front apron (near walls) painted after folios for honest occlusion
    const pFL0 = project(x0 + 2, y1, 0);
    const pFR0 = project(x1 - 2, y1, 0);
    const pBR0 = project(x1, y0 + 4, 0);
    const pFL1 = project(x0 + 2, y1, wallH);
    const pFR1 = project(x1 - 2, y1, wallH);
    const pBR1 = project(x1, y0 + 4, wallH);

    const nearApron = [
      `M${fmt(pFL1[0])} ${fmt(pFL1[1])}`,
      `L${fmt(pFR1[0])} ${fmt(pFR1[1])}`,
      `L${fmt(pBR1[0])} ${fmt(pBR1[1])}`,
      `L${fmt(pBR0[0])} ${fmt(pBR0[1])}`,
      `L${fmt(pFR0[0])} ${fmt(pFR0[1])}`,
      `L${fmt(pFL0[0])} ${fmt(pFL0[1])}`,
      "Z",
    ].join(" ");

    const nearTopCrease = [
      `M${fmt(pFL1[0])} ${fmt(pFL1[1])}`,
      `L${fmt(pFR1[0])} ${fmt(pFR1[1])}`,
      `L${fmt(pBR1[0])} ${fmt(pBR1[1])}`,
    ].join(" ");

    const nearBaseEdge = [
      `M${fmt(pFL0[0])} ${fmt(pFL0[1])}`,
      `L${fmt(pFR0[0])} ${fmt(pFR0[1])}`,
      `L${fmt(pBR0[0])} ${fmt(pBR0[1])}`,
    ].join(" ");

    const hx = (x0 + x1) / 2;
    const pull = filletPath(
      [
        [hx - 11, 5.5],
        [hx + 11, 5.5],
        [hx + 11, 10.5],
        [hx - 11, 10.5],
      ],
      [2.2, 2.2, 2.2, 2.2],
      (u, v) => project(u, y1, v),
    );

    return { base, rim, innerRim, nearApron, nearTopCrease, nearBaseEdge, pull };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setPrefersReducedMotion(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    targetRef.current = FOLIOS.map((f, i) => {
      if (activeIndex === null) {
        return { lean: f.restLean, lift: f.restLift };
      }
      if (i === activeIndex) {
        return { lean: 0, lift: 15 };
      }
      if (i < activeIndex) {
        return { lean: -22, lift: 0 };
      }
      return { lean: 14, lift: 0 };
    });

    if (prefersReducedMotion) {
      currentRef.current = targetRef.current.map((t) => ({ ...t }));
      setKinematics(currentRef.current.map((t) => ({ ...t })));
      return;
    }

    if (rafRef.current !== null) {
      return;
    }

    const step = () => {
      let moving = false;
      const next = currentRef.current.map((cur, i) => {
        const tgt = targetRef.current[i];
        const dLean = tgt.lean - cur.lean;
        const dLift = tgt.lift - cur.lift;
        if (Math.abs(dLean) > 0.08 || Math.abs(dLift) > 0.08) {
          moving = true;
          return {
            lean: cur.lean + dLean * 0.16,
            lift: cur.lift + dLift * 0.16,
          };
        }
        return { lean: tgt.lean, lift: tgt.lift };
      });

      currentRef.current = next;
      setKinematics(next);

      if (moving) {
        rafRef.current = window.requestAnimationFrame(step);
      } else {
        rafRef.current = null;
      }
    };

    rafRef.current = window.requestAnimationFrame(step);

    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [activeIndex, prefersReducedMotion]);

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!interactive || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const sx = ((event.clientX - rect.left) / rect.width) * 280;
    const sy = ((event.clientY - rect.top) / rect.height) * 200;
    const hit = hitTest(sx, sy);
    setActiveIndex(hit >= 0 ? hit : null);
  };

  const handlePointerLeave = () => {
    if (!interactive) return;
    setActiveIndex(null);
  };

  const highlightedIndex = activeIndex ?? REST_FOCUS;
  const fill = SURFACE_FILL[surface];

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 280 200"
      role="img"
      aria-label={label}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={cn(
        "block h-auto w-full max-w-[260px] select-none",
        interactive && "cursor-default",
        className,
      )}
    >
      {/* Far tray silhouette and rim */}
      <g fill={fill} strokeLinecap="round" strokeLinejoin="round">
        <path d={trayPaths.base} stroke="var(--rule-grey)" strokeWidth={1.1} />
        <path d={trayPaths.rim} stroke="var(--ink)" strokeWidth={1.25} />
        <path d={trayPaths.innerRim} fill="none" stroke="var(--rule-grey)" strokeWidth={1} />
      </g>

      {/* Stacked archival folios, painted back to front */}
      <g strokeLinecap="round" strokeLinejoin="round">
        {FOLIOS.map((spec, i) => {
          const { lean, lift } = kinematics[i];
          const pose = computeFolioPose(spec, lean, lift);
          const isHighlighted = i === highlightedIndex;
          const strokeColor = isHighlighted ? "var(--brick)" : "var(--ink)";

          return (
            <g key={spec.id}>
              <path
                d={pose.back}
                fill={fill}
                stroke="var(--rule-grey)"
                strokeWidth={0.95}
              />
              <path
                d={pose.face}
                fill={fill}
                stroke={strokeColor}
                strokeWidth={isHighlighted ? 1.45 : 1.2}
              />
              <path
                d={pose.headerRule}
                fill="none"
                stroke={isHighlighted ? "var(--brick)" : "var(--rule-grey)"}
                strokeWidth={1}
              />
              <path
                d={pose.bodyRules}
                fill="none"
                stroke="var(--rule-grey)"
                strokeWidth={0.9}
              />
              {pose.aperture ? (
                <path
                  d={pose.aperture}
                  fill="none"
                  stroke={isHighlighted ? "var(--brick)" : "var(--rule-grey)"}
                  strokeWidth={0.95}
                />
              ) : null}
              {pose.punches.map((pt, k) => {
                const isMarker = k === spec.punchIndex;
                return (
                  <circle
                    key={k}
                    cx={pt[0]}
                    cy={pt[1]}
                    r={isMarker ? 1.35 : 0.95}
                    fill={
                      isMarker
                        ? isHighlighted
                          ? "var(--brick)"
                          : "var(--ink)"
                        : "none"
                    }
                    stroke={
                      isMarker
                        ? isHighlighted
                          ? "var(--brick)"
                          : "var(--ink)"
                        : "var(--rule-grey)"
                    }
                    strokeWidth={0.8}
                  />
                );
              })}
            </g>
          );
        })}
      </g>

      {/* Near tray apron occluding lower folio edges cleanly */}
      <g strokeLinecap="round" strokeLinejoin="round">
        <path d={trayPaths.nearApron} fill={fill} stroke="none" />
        <path d={trayPaths.nearTopCrease} fill="none" stroke="var(--rule-grey)" strokeWidth={1} />
        <path d={trayPaths.nearBaseEdge} fill="none" stroke="var(--ink)" strokeWidth={1.25} />
        <path d={trayPaths.pull} fill="none" stroke="var(--rule-grey)" strokeWidth={1} />
      </g>
    </svg>
  );
}
