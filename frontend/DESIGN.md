# IIHS Media Archive — Design System Specification

## Overview

IIHS Media Archive is the internal research archive and discovery workspace for the Indian Institute for Human Settlements (IIHS). The interface pairs an editorial print sensibility—warm sand surfaces, hairline rules, Georgia serif headings, and crisp Arial UI copy—with high-density archival tooling across four pillars: **Search**, **Browse**, **People**, and **Inventory**.

Every visual decision prioritizes legibility, institutional restraint, and fast scanning of photographs, documents, audio recordings, and video footage.

```yaml
design_tokens:
  palette:
    brick: "#8c2914"
    brick_hover: "#742110"
    brick_active: "#611b0d"
    warm_sand: "#e9e6d3"
    sand_deep: "#d8d5c4"
    sand_light: "#f2efde"
    ink: "#222222"
    ink_muted: "rgba(34, 34, 34, 0.68)"
    ink_subtle: "rgba(34, 34, 34, 0.52)"
    rule_grey: "#a7a7a7"
    hairline: "rgba(167, 167, 167, 0.52)"
    hairline_strong: "rgba(167, 167, 167, 0.8)"
    white: "#ffffff"
  typography:
    serif: 'Georgia, "Times New Roman", serif'
    sans: "Arial, Helvetica, sans-serif"
    mono: '"SFMono-Regular", Consolas, monospace'
    numeric_variant: "tabular-nums"
  radii:
    sm: "4px"
    md: "6px"
    lg: "10px"
    xl: "12px"
    pill: "9999px"
  motion:
    ease_editorial: "cubic-bezier(0.22, 1, 0.36, 1)"
    duration_fast: "150ms"
    duration_base: "180ms"
    duration_enter: "240ms"
    reduced_motion: "respect prefers-reduced-motion: reduce"
  accessibility:
    wcag_target: "AA"
    contrast_ratios:
      ink_on_white: "15.9:1"
      ink_on_sand_light: "13.8:1"
      ink_on_warm_sand: "12.7:1"
      brick_on_white: "8.2:1"
      brick_on_sand_light: "7.1:1"
      white_on_brick: "8.2:1"
```

## Colors

The IIHS palette is fixed and derived from institutional print and architectural materials. Never introduce off-palette accents, dark mode inversions, or CSS gradients.

| Token | Hex / Value | Role |
| --- | --- | --- |
| `--brick` | `#8c2914` | Primary action, active tab indicator, focus ring, editorial kicker |
| `--brick-hover` | `#742110` | Primary button hover |
| `--brick-active` | `#611b0d` | Primary button active |
| `--warm-sand` | `#e9e6d3` | Secondary panels, brand panel, active pill fill |
| `--sand-deep` | `#d8d5c4` | Hover fills on light surfaces, media placeholders |
| `--sand-light` | `#f2efde` | Page canvas background, navigation strip tint |
| `--ink` | `#222222` | Primary body copy, headings, icons |
| `--rule-grey` | `#a7a7a7` | Structural dividers and hairline borders |
| `--white` | `#ffffff` | Cards, header bar, form inputs, drawers |

## Typography

- **Editorial Headings (`--font-app-serif`)**: `Georgia, "Times New Roman", serif` with tight tracking (`-0.015em` to `-0.025em`) and regular/medium weight (`400`–`500`) for page titles, brand lockups, and section headers.
- **UI & Body (`--font-app-sans`)**: `Arial, Helvetica, sans-serif` for navigation, controls, metadata labels, and body copy.
- **Technical Metadata (`--font-app-mono`)**: `"SFMono-Regular", Consolas, monospace` with `font-variant-numeric: tabular-nums` for counts, file sizes, timestamps, drive IDs, and similarity scores.

## Layout

- **4px spacing rhythm**: All padding, gaps, and control heights follow multiples of `4px` (`h-8`, `h-9`, `h-10`, `min-h-14`).
- **Sticky chrome**: `AppHeader` (`min-h-14`, white surface, bottom hairline) sits above `ArchiveSectionNav` (`h-11`, light-sand tint, bottom hairline).
- **Split-panel authentication**: `AuthShell` uses a `1120px` max-width two-column frame (`0.94fr` warm-sand brand panel + `1.06fr` white form panel) collapsing cleanly to a single column below `760px`.
- **Horizontal overflow**: Prevented globally via `overflow-x: clip`.

## Elevation & Depth

Depth is communicated primarily through **surface value contrast** (`--sand-light` canvas → `--white` card) and **1px hairline borders** (`--hairline` / `--hairline-strong`), rather than heavy drop shadows.

- **Resting cards**: `1px solid var(--hairline)` on `--white`, no shadow.
- **Interactive card hover (`.iihs-card:hover`)**: Subtle `translateY(-2px)` lift with `0 8px 24px rgba(34, 34, 34, 0.08)` and `rgba(140, 41, 20, 0.38)` border tint.
- **Framed containers (`.auth-frame`, modals, drawers)**: `0 1px 2px rgba(34, 34, 34, 0.04), 0 16px 40px rgba(34, 34, 34, 0.07)`.

## Shapes

- **Inputs & Buttons**: `5px`–`6px` radius (`rounded-md`).
- **Cards & Thumbnails**: `6px`–`8px` radius (`rounded-md` / `rounded-lg`).
- **Top-level Frames & Dialogs**: `10px`–`12px` radius (`rounded-xl`).
- **Status Badges & Filter Chips**: `9999px` (`rounded-full`) or `6px` (`rounded-md`) with 1px hairline border.

## Motion & Micro-interaction

Motion is restrained, editorial, and purposeful—never bouncy or decorative.

- **Easing curve**: `cubic-bezier(0.22, 1, 0.36, 1)` (fast settle, zero overshoot).
- **Card hover (`.iihs-card`)**: `border-color 180ms`, `box-shadow 220ms`, `transform 220ms` (`translateY(-2px)`). Never use `transition-all` or `hover:scale-*`.
- **Panel & Drawer entrances**: `.iihs-panel-enter` (`opacity` + `6px` vertical rise, `240ms`) and `.iihs-drawer-enter` (`16px` horizontal slide-in, `240ms`).
- **Navigation indicator**: `ArchiveSectionNav` slides a `2px` `#8c2914` underline smoothly between active pillars via `transition-[transform,width]`.
- **Tactile CTA feedback**: Primary archival actions (such as Upload) use `ClickSpark` with `#8c2914` brick sparks (`sparkSize={8}`, `sparkRadius={14}`, `sparkCount={6}`, `duration={320}`).
- **Editorial typography reveal**: `SplitText` (`effect="rise"`, `trigger="load"`, `duration={0.55}`, `delay={28}`) on auth brand heading; `AnimatedContent` for staggered section reveals.
- **Reduced motion**: Every CSS animation/transition and GSAP/Canvas effect respects `@media (prefers-reduced-motion: reduce)`.

## Voice & Content Strategy

- **Tone**: Clear, institutional, calm, and archival—avoid marketing superlatives, exclamation marks, or casual slang.
- **Labels**: Concise nouns for pillars (`Search`, `Browse`, `People`, `Inventory`) and direct verbs for actions (`Upload`, `Sign in`, `Review`).
- **Metadata**: Always prefer exact counts, dates, and relative archive paths over vague summaries.

## Components

- **`AppHeader`**: Shared top bar with IIHS SVG mark, Georgia serif "Media Archive" lockup, optional centered slot, and right-aligned utility actions (`Settings`, `User administration`, `SessionActions`).
- **`ArchiveSectionNav`**: Four-pillar navigation strip (`Search`, `Browse`, `People`, `Inventory`) with animated brick bottom underline and `ClickSpark`-wrapped `Upload` CTA.
- **`AuthShell`**: Split-panel editorial shell for sign-in, registration, and verification flows.
- **`AnimatedContent` & `ClickSpark` & `SplitText`**: React Bits motion primitives configured for IIHS restraint and `prefers-reduced-motion` compliance.
- **`.iihs-card` & `.iihs-kpi-card`**: Standard surface utilities for archival results and KPI readouts.

## Do's and Don'ts

### Do
- Use the exact IIHS CSS custom properties (`--brick`, `--warm-sand`, `--sand-light`, `--sand-deep`, `--ink`, `--rule-grey`, `--white`).
- Use explicit transition properties (`transition-colors`, `transition-[transform,width]`) with `cubic-bezier(0.22, 1, 0.36, 1)`.
- Use `tabular-nums` for all numeric counts, sizes, and timestamps.
- Ensure every interactive element has a visible `2px solid var(--brick)` `:focus-visible` outline.

### Don't
- Never use CSS gradients (`bg-gradient-*`, `linear-gradient`, `radial-gradient`) on UI surfaces.
- Never use `transition-all`, `hover:scale-*`, or `group-hover:scale-*`.
- Never introduce off-palette blues, purples, or neon accent colors.
- Never omit `@media (prefers-reduced-motion: reduce)` fallbacks for animations.
