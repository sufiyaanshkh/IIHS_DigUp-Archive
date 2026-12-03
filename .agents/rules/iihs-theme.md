Scope: frontend/**
# IIHS Brand & Visual Theme Guardrails

When using any UI skill or component library (Astryx, Hallmark, Unslop, Hairline, 21st.dev), ALWAYS preserve the existing IIHS Media Archive visual identity defined in `frontend/src/app/globals.css`:

- **Color palette (mandatory — never replace with purple/blue/neon/dark-mode defaults):**
  - Primary accent (`--brick`): `#8c2914`
  - Warm sand surface (`--warm-sand`): `#e9e6d3`
  - Deep sand surface (`--sand-deep`): `#d8d5c4`
  - Page background (`--sand-light` / `--background`): `#f2efde`
  - Primary text (`--ink` / `--foreground`): `#222222`
  - Hairline borders/rules (`--rule-grey`): `#a7a7a7`
  - Card/panel surface (`--white` / `--surface`): `#ffffff`
- **Typography & pattern:**
  - Editorial serif headings (`Georgia, "Times New Roman", serif`) for brand/auth display titles, clean sans-serif (`Arial, Helvetica, sans-serif`) for UI body/controls, monospace (`"SFMono-Regular", Consolas, monospace`) for technical metadata/timestamps/counts.
  - Warm editorial archive aesthetic: crisp 1px `--rule-grey` rules, `--white` panels framed on `--sand-light`/`--sand-deep`, `--brick` reserved for primary actions, active states, focus rings, and kickers.
- **Override precedence:** If Hallmark, Unslop, Hairline, Astryx, or a 21st.dev component proposes a different color palette or generic SaaS theme, keep the layout/craft improvements but map every color and surface back to the IIHS tokens above.
