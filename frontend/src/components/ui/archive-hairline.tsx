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

/* -------------------------------------------------------------------------- */
/* Shared helpers for companion hairline figures                              */
/* -------------------------------------------------------------------------- */

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  return reduced;
}

function makeProjector(ox: number, oy: number, scale: number) {
  return (x: number, y: number, z: number): Pt => {
    const rx = (x - y) * COS45;
    const ry = (x + y) * SIN45 * 0.5 - z;
    return [ox + rx * scale, oy + ry * scale];
  };
}

function isoPoly(points: Pt[], mapPt: (u: number, v: number) => Pt, closed = true): string {
  if (points.length === 0) return "";
  const cmds = points.map((p, idx) => {
    const [sx, sy] = mapPt(p[0], p[1]);
    return `${idx === 0 ? "M" : "L"}${fmt(sx)} ${fmt(sy)}`;
  });
  if (closed) cmds.push("Z");
  return cmds.join(" ");
}

function isoCircle(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  steps: number,
  mapPt: (u: number, v: number) => Pt,
): string {
  const pts: Pt[] = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return isoPoly(pts, mapPt, true);
}

/* -------------------------------------------------------------------------- */
/* 1. IndexingHairline — Compact Isometric Indexing Loom / Scanner            */
/* -------------------------------------------------------------------------- */

const SCAN_REST_Y = 24;
const SCAN_MIN_Y = 8;
const SCAN_MAX_Y = 42;

export function IndexingHairline({
  surface = "white",
  className,
}: {
  surface?: "white" | "sand";
  className?: string;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const reducedMotion = usePrefersReducedMotion();
  const [scanY, setScanY] = useState(SCAN_REST_Y);
  const [isActive, setIsActive] = useState(false);

  const curRef = useRef(SCAN_REST_Y);
  const tgtRef = useRef(SCAN_REST_Y);
  const rafRef = useRef<number | null>(null);

  const p = useMemo(() => makeProjector(58, 44, 1.05), []);

  const staticPaths = useMemo(() => {
    const bedW = 46;
    const bedD = 50;
    const baseH = 7;

    const baseBottom = filletPath(
      [
        [0, 0],
        [bedW, 0],
        [bedW, bedD],
        [0, bedD],
      ],
      [3, 3, 3, 3],
      (u, v) => p(u, v, 0),
    );
    const baseTop = filletPath(
      [
        [0, 0],
        [bedW, 0],
        [bedW, bedD],
        [0, bedD],
      ],
      [3, 3, 3, 3],
      (u, v) => p(u, v, baseH),
    );

    const glassPlate = filletPath(
      [
        [5, 5],
        [bedW - 5, 5],
        [bedW - 5, bedD - 5],
        [5, bedD - 5],
      ],
      [1.8, 1.8, 1.8, 1.8],
      (u, v) => p(u, v, baseH),
    );

    const docSheet = filletPath(
      [
        [9, 9],
        [bedW - 9, 9],
        [bedW - 9, bedD - 9],
        [9, bedD - 9],
      ],
      [1.2, 1.2, 1.2, 1.2],
      (u, v) => p(u, v, baseH + 1),
    );

    const docRules = [16, 23, 30, 37]
      .map((y) => linePath(p(13, y, baseH + 1), p(bedW - 14, y, baseH + 1)))
      .join(" ");

    const railLeft = linePath(p(2.5, 4, baseH + 2.5), p(2.5, bedD - 4, baseH + 2.5));
    const railRight = linePath(p(bedW - 2.5, 4, baseH + 2.5), p(bedW - 2.5, bedD - 4, baseH + 2.5));

    const frontEdgeLeft = linePath(p(0, bedD - 2, 0), p(0, bedD - 2, baseH));
    const frontEdgeCenter = linePath(p(bedW, bedD - 2, 0), p(bedW, bedD - 2, baseH));
    const frontEdgeRight = linePath(p(bedW, 2, 0), p(bedW, 2, baseH));

    return {
      baseBottom,
      baseTop,
      glassPlate,
      docSheet,
      docRules,
      railLeft,
      railRight,
      frontEdgeLeft,
      frontEdgeCenter,
      frontEdgeRight,
    };
  }, [p]);

  const animateTo = (target: number) => {
    tgtRef.current = target;
    if (reducedMotion) {
      curRef.current = target;
      setScanY(target);
      return;
    }
    if (rafRef.current !== null) return;

    const tick = () => {
      const diff = tgtRef.current - curRef.current;
      if (Math.abs(diff) > 0.12) {
        curRef.current += diff * 0.2;
        setScanY(curRef.current);
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        curRef.current = tgtRef.current;
        setScanY(tgtRef.current);
        rafRef.current = null;
      }
    };
    rafRef.current = window.requestAnimationFrame(tick);
  };

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const t = Math.max(0, Math.min(1, (1 - nx) * 0.45 + ny * 0.55));
    setIsActive(true);
    animateTo(SCAN_MIN_Y + t * (SCAN_MAX_Y - SCAN_MIN_Y));
  };

  const handlePointerLeave = () => {
    setIsActive(false);
    animateTo(SCAN_REST_Y);
  };

  const fill = SURFACE_FILL[surface];
  const baseH = 7;
  const bedW = 46;
  const barZ = baseH + 7;

  const beamPath = linePath(p(8, scanY, baseH + 1.2), p(bedW - 8, scanY, baseH + 1.2));
  const gantryTop = filletPath(
    [
      [1, scanY - 2.5],
      [bedW - 1, scanY - 2.5],
      [bedW - 1, scanY + 2.5],
      [1, scanY + 2.5],
    ],
    [1.2, 1.2, 1.2, 1.2],
    (u, v) => p(u, v, barZ),
  );
  const gantryFront = isoPoly(
    [
      [1, barZ],
      [bedW - 1, barZ],
      [bedW - 1, barZ - 3.2],
      [1, barZ - 3.2],
    ],
    (u, v) => p(u, scanY + 2.5, v),
  );
  const leftPost = linePath(p(2.5, scanY, baseH + 2.5), p(2.5, scanY, barZ - 2.5));
  const rightPost = linePath(p(bedW - 2.5, scanY, baseH + 2.5), p(bedW - 2.5, scanY, barZ - 2.5));
  const sensorNode = p(bedW - 4.5, scanY, barZ + 0.4);

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 120 96"
      aria-hidden="true"
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={cn("block h-16 w-20 select-none", className)}
    >
      {/* Plinth base & top deck */}
      <g fill={fill} strokeLinecap="round" strokeLinejoin="round">
        <path d={staticPaths.baseBottom} stroke="var(--rule-grey)" strokeWidth={1} />
        <path d={staticPaths.frontEdgeLeft} fill="none" stroke="var(--rule-grey)" strokeWidth={0.9} />
        <path d={staticPaths.frontEdgeCenter} fill="none" stroke="var(--ink)" strokeWidth={1.1} />
        <path d={staticPaths.frontEdgeRight} fill="none" stroke="var(--rule-grey)" strokeWidth={0.9} />
        <path d={staticPaths.baseTop} stroke="var(--ink)" strokeWidth={1.2} />
        <path d={staticPaths.glassPlate} fill="none" stroke="var(--rule-grey)" strokeWidth={0.9} />
      </g>

      {/* Archival sheet resting on flatbed */}
      <g strokeLinecap="round" strokeLinejoin="round">
        <path d={staticPaths.docSheet} fill={fill} stroke="var(--ink)" strokeWidth={1} />
        <path d={staticPaths.docRules} fill="none" stroke="var(--rule-grey)" strokeWidth={0.85} />
        <path d={staticPaths.railLeft} fill="none" stroke="var(--rule-grey)" strokeWidth={0.9} />
        <path d={staticPaths.railRight} fill="none" stroke="var(--rule-grey)" strokeWidth={0.9} />
      </g>

      {/* Optical scan beam on document surface */}
      <path
        d={beamPath}
        fill="none"
        stroke="var(--brick)"
        strokeWidth={isActive ? 1.45 : 1.15}
        strokeLinecap="round"
      />

      {/* Moving gantry bridge */}
      <g strokeLinecap="round" strokeLinejoin="round">
        <path d={leftPost} fill="none" stroke="var(--ink)" strokeWidth={1.1} />
        <path d={rightPost} fill="none" stroke="var(--ink)" strokeWidth={1.1} />
        <path d={gantryFront} fill={fill} stroke="var(--ink)" strokeWidth={1.05} />
        <path
          d={gantryTop}
          fill={fill}
          stroke={isActive ? "var(--brick)" : "var(--ink)"}
          strokeWidth={1.2}
        />
        <circle
          cx={sensorNode[0]}
          cy={sensorNode[1]}
          r={1.45}
          fill="var(--brick)"
          stroke="var(--brick)"
          strokeWidth={0.6}
        />
      </g>
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. PortraitHairline — Isometric Portrait Frame for People Directory        */
/* -------------------------------------------------------------------------- */

export function PortraitHairline({
  surface = "white",
  className,
}: {
  surface?: "white" | "sand";
  className?: string;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const reducedMotion = usePrefersReducedMotion();
  const [pose, setPose] = useState({ lift: 0, lean: -11 });
  const [isActive, setIsActive] = useState(false);

  const curRef = useRef({ lift: 0, lean: -11 });
  const tgtRef = useRef({ lift: 0, lean: -11 });
  const rafRef = useRef<number | null>(null);

  const p = useMemo(() => makeProjector(76, 98, 1.12), []);

  const trayPaths = useMemo(() => {
    const x0 = -8;
    const x1 = 68;
    const y0 = -12;
    const y1 = 26;
    const h = 7;

    const base = filletPath(
      [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ],
      [4, 4, 4, 4],
      (u, v) => p(u, v, 0),
    );
    const rim = filletPath(
      [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ],
      [4, 4, 4, 4],
      (u, v) => p(u, v, h),
    );
    const groove = linePath(p(2, 12, h), p(58, 12, h));

    // Rear shadow/backup plate fixed in tray
    const rearRad = (-16 * Math.PI) / 180;
    const rearPt = (u: number, v: number): Pt =>
      p(u + 4, 2 + v * Math.sin(rearRad), 5 + v * Math.cos(rearRad));

    const rearPlate = filletPath(
      [
        [0, 0],
        [52, 0],
        [52, 62],
        [0, 62],
      ],
      [2.4, 2.4, 2.4, 2.4],
      rearPt,
    );

    return { base, rim, groove, rearPlate };
  }, [p]);

  const animateTo = (lift: number, lean: number) => {
    tgtRef.current = { lift, lean };
    if (reducedMotion) {
      curRef.current = { lift, lean };
      setPose({ lift, lean });
      return;
    }
    if (rafRef.current !== null) return;

    const tick = () => {
      const dLift = tgtRef.current.lift - curRef.current.lift;
      const dLean = tgtRef.current.lean - curRef.current.lean;
      if (Math.abs(dLift) > 0.08 || Math.abs(dLean) > 0.08) {
        curRef.current = {
          lift: curRef.current.lift + dLift * 0.16,
          lean: curRef.current.lean + dLean * 0.16,
        };
        setPose({ ...curRef.current });
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        curRef.current = { ...tgtRef.current };
        setPose({ ...curRef.current });
        rafRef.current = null;
      }
    };
    rafRef.current = window.requestAnimationFrame(tick);
  };

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setIsActive(true);
    animateTo(8, -4 + (nx - 0.5) * 6);
  };

  const handlePointerLeave = () => {
    setIsActive(false);
    animateTo(0, -11);
  };

  const fill = SURFACE_FILL[surface];
  const rad = (pose.lean * Math.PI) / 180;
  const s = Math.sin(rad);
  const c = Math.cos(rad);
  const plateW = 54;
  const plateH = 66;
  const thick = 1.8;

  const frontPt = (u: number, v: number): Pt =>
    p(u + 3, 12 + v * s, 6 + v * c + pose.lift);
  const backPt = (u: number, v: number): Pt =>
    p(u + 3, 12 + v * s - thick * c, 6 + v * c + thick * s + pose.lift);

  const framePts: Pt[] = [
    [0, 0],
    [plateW, 0],
    [plateW, plateH],
    [0, plateH],
  ];
  const backFrame = filletPath(framePts, [2.4, 2.4, 2.4, 2.4], backPt);
  const frontFrame = filletPath(framePts, [2.4, 2.4, 2.4, 2.4], frontPt);

  const matWindow = filletPath(
    [
      [8, 16],
      [plateW - 8, 16],
      [plateW - 8, plateH - 9],
      [8, plateH - 9],
    ],
    [1.6, 1.6, 1.6, 1.6],
    frontPt,
  );

  // Geometric portrait silhouette inside mat window
  const headPath = isoCircle(plateW / 2, 43, 7.5, 8.2, 16, frontPt);
  const shoulderPts: Pt[] = [];
  for (let i = 0; i <= 12; i++) {
    const a = Math.PI - (i / 12) * Math.PI;
    shoulderPts.push([plateW / 2 + Math.cos(a) * 15, 16 + Math.sin(a) * 13.5]);
  }
  const shouldersPath = isoPoly(shoulderPts, frontPt, false);

  // Corner mounting marks
  const mountTicks = [
    linePath(frontPt(10.5, plateH - 11.5), frontPt(14.5, plateH - 11.5)),
    linePath(frontPt(10.5, plateH - 11.5), frontPt(10.5, plateH - 15.5)),
    linePath(frontPt(plateW - 10.5, 18.5), frontPt(plateW - 14.5, 18.5)),
    linePath(frontPt(plateW - 10.5, 18.5), frontPt(plateW - 10.5, 22.5)),
  ].join(" ");

  // Caption index rules below aperture
  const captionPrimary = linePath(frontPt(10, 10), frontPt(plateW - 18, 10));
  const captionSecondary = linePath(frontPt(10, 6), frontPt(plateW - 28, 6));

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 180 140"
      aria-hidden="true"
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={cn("block h-28 w-36 select-none", className)}
    >
      {/* Display tray base */}
      <g fill={fill} strokeLinecap="round" strokeLinejoin="round">
        <path d={trayPaths.base} stroke="var(--rule-grey)" strokeWidth={1} />
        <path d={trayPaths.rim} stroke="var(--ink)" strokeWidth={1.15} />
        <path d={trayPaths.groove} fill="none" stroke="var(--rule-grey)" strokeWidth={0.9} />
      </g>

      {/* Secondary resting plate behind */}
      <path
        d={trayPaths.rearPlate}
        fill={fill}
        stroke="var(--rule-grey)"
        strokeWidth={1}
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Primary matted portrait plate */}
      <g strokeLinecap="round" strokeLinejoin="round">
        <path d={backFrame} fill={fill} stroke="var(--rule-grey)" strokeWidth={0.95} />
        <path
          d={frontFrame}
          fill={fill}
          stroke={isActive ? "var(--brick)" : "var(--ink)"}
          strokeWidth={isActive ? 1.35 : 1.2}
        />
        <path
          d={matWindow}
          fill="none"
          stroke={isActive ? "var(--brick)" : "var(--ink)"}
          strokeWidth={1}
        />
        <path d={headPath} fill="none" stroke="var(--ink)" strokeWidth={1.05} />
        <path d={shouldersPath} fill="none" stroke="var(--ink)" strokeWidth={1.05} />
        <path
          d={mountTicks}
          fill="none"
          stroke="var(--brick)"
          strokeWidth={isActive ? 1.15 : 0.9}
        />
        <path d={captionPrimary} fill="none" stroke="var(--rule-grey)" strokeWidth={0.95} />
        <path d={captionSecondary} fill="none" stroke="var(--rule-grey)" strokeWidth={0.85} />
      </g>
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. VaultHairline — Isometric Archival Seal / Key for Error & 404 Pages     */
/* -------------------------------------------------------------------------- */

export function VaultHairline({
  surface = "sand",
  className,
}: {
  surface?: "white" | "sand";
  className?: string;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const reducedMotion = usePrefersReducedMotion();
  const [pose, setPose] = useState({ lift: 0, yaw: 0 });
  const [isActive, setIsActive] = useState(false);

  const curRef = useRef({ lift: 0, yaw: 0 });
  const tgtRef = useRef({ lift: 0, yaw: 0 });
  const rafRef = useRef<number | null>(null);

  const p = useMemo(() => makeProjector(90, 84, 1.15), []);

  const ledgerPaths = useMemo(() => {
    const hw = 30;
    const hd = 28;
    const h = 13;

    const base = filletPath(
      [
        [-hw, -hd],
        [hw, -hd],
        [hw, hd],
        [-hw, hd],
      ],
      [4, 4, 4, 4],
      (u, v) => p(u, v, 0),
    );
    const midBand = filletPath(
      [
        [-hw, -hd],
        [hw, -hd],
        [hw, hd],
        [-hw, hd],
      ],
      [4, 4, 4, 4],
      (u, v) => p(u, v, h * 0.48),
    );
    const lid = filletPath(
      [
        [-hw, -hd],
        [hw, -hd],
        [hw, hd],
        [-hw, hd],
      ],
      [4, 4, 4, 4],
      (u, v) => p(u, v, h),
    );
    const innerBorder = filletPath(
      [
        [-hw + 5, -hd + 5],
        [hw - 5, -hd + 5],
        [hw - 5, hd - 5],
        [-hw + 5, hd - 5],
      ],
      [2.4, 2.4, 2.4, 2.4],
      (u, v) => p(u, v, h),
    );

    const outerSeal = isoCircle(0, 0, 14, 14, 20, (u, v) => p(u, v, h + 0.5));
    const innerSeal = isoCircle(0, 0, 9.5, 9.5, 18, (u, v) => p(u, v, h + 0.5));
    const sealCross = [
      linePath(p(-5, 0, h + 0.5), p(5, 0, h + 0.5)),
      linePath(p(0, -5, h + 0.5), p(0, 5, h + 0.5)),
    ].join(" ");

    return { base, midBand, lid, innerBorder, outerSeal, innerSeal, sealCross };
  }, [p]);

  const animateTo = (lift: number, yaw: number) => {
    tgtRef.current = { lift, yaw };
    if (reducedMotion) {
      curRef.current = { lift, yaw };
      setPose({ lift, yaw });
      return;
    }
    if (rafRef.current !== null) return;

    const tick = () => {
      const dLift = tgtRef.current.lift - curRef.current.lift;
      const dYaw = tgtRef.current.yaw - curRef.current.yaw;
      if (Math.abs(dLift) > 0.08 || Math.abs(dYaw) > 0.08) {
        curRef.current = {
          lift: curRef.current.lift + dLift * 0.16,
          yaw: curRef.current.yaw + dYaw * 0.16,
        };
        setPose({ ...curRef.current });
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        curRef.current = { ...tgtRef.current };
        setPose({ ...curRef.current });
        rafRef.current = null;
      }
    };
    rafRef.current = window.requestAnimationFrame(tick);
  };

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setIsActive(true);
    animateTo(8, (nx - 0.5) * 16);
  };

  const handlePointerLeave = () => {
    setIsActive(false);
    animateTo(0, 0);
  };

  const fill = SURFACE_FILL[surface];
  const keyZ = 22 + pose.lift;
  const yawRad = (pose.yaw * Math.PI) / 180;
  const cy = Math.cos(yawRad);
  const sy = Math.sin(yawRad);

  const keyPt = (u: number, v: number, dz = 0): Pt => {
    const rx = u * cy - v * sy;
    const ry = u * sy + v * cy;
    return p(rx, ry, keyZ + dz);
  };

  // Archival key: oval bow + shaft + stepped bit
  const bowOuter = isoCircle(-14, 0, 8.5, 7.2, 16, (u, v) => keyPt(u, v));
  const bowInner = isoCircle(-14, 0, 4.2, 3.5, 14, (u, v) => keyPt(u, v));
  const shaft = filletPath(
    [
      [-6, -1.6],
      [21, -1.6],
      [21, 1.6],
      [-6, 1.6],
    ],
    [0.6, 0.8, 0.8, 0.6],
    (u, v) => keyPt(u, v),
  );
  const keyBit = isoPoly(
    [
      [10, 1.6],
      [19, 1.6],
      [19, 8.2],
      [15.6, 8.2],
      [15.6, 5.2],
      [13.4, 5.2],
      [13.4, 7.6],
      [10, 7.6],
    ],
    (u, v) => keyPt(u, v),
  );
  const keyShadow = linePath(p(-18, 0, 13.6), p(18, 0, 13.6));

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 180 140"
      aria-hidden="true"
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={cn("block h-28 w-36 select-none", className)}
    >
      {/* Archival vault box */}
      <g fill={fill} strokeLinecap="round" strokeLinejoin="round">
        <path d={ledgerPaths.base} stroke="var(--rule-grey)" strokeWidth={1.05} />
        <path d={ledgerPaths.midBand} stroke="var(--rule-grey)" strokeWidth={0.95} />
        <path d={ledgerPaths.lid} stroke="var(--ink)" strokeWidth={1.2} />
        <path d={ledgerPaths.innerBorder} fill="none" stroke="var(--rule-grey)" strokeWidth={0.9} />
      </g>

      {/* Embossed archival seal medallion */}
      <g strokeLinecap="round" strokeLinejoin="round">
        <path
          d={ledgerPaths.outerSeal}
          fill={fill}
          stroke={isActive ? "var(--brick)" : "var(--ink)"}
          strokeWidth={1.15}
        />
        <path
          d={ledgerPaths.innerSeal}
          fill="none"
          stroke="var(--brick)"
          strokeWidth={isActive ? 1.15 : 0.95}
        />
        <path d={ledgerPaths.sealCross} fill="none" stroke="var(--rule-grey)" strokeWidth={0.85} />
        <path
          d={keyShadow}
          fill="none"
          stroke="var(--rule-grey)"
          strokeWidth={0.8}
          strokeDasharray="2 2.5"
        />
      </g>

      {/* Floating archival key */}
      <g strokeLinecap="round" strokeLinejoin="round">
        <path
          d={keyBit}
          fill={fill}
          stroke={isActive ? "var(--brick)" : "var(--ink)"}
          strokeWidth={1.15}
        />
        <path
          d={shaft}
          fill={fill}
          stroke={isActive ? "var(--brick)" : "var(--ink)"}
          strokeWidth={1.15}
        />
        <path
          d={bowOuter}
          fill={fill}
          stroke={isActive ? "var(--brick)" : "var(--ink)"}
          strokeWidth={1.25}
        />
        <path d={bowInner} fill={fill} stroke="var(--rule-grey)" strokeWidth={0.95} />
      </g>
    </svg>
  );
}
