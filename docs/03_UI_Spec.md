# 03_UI_Spec.md — Design System & Visual Token Lock ("The Luminous Curator")

## 1. Design Philosophy
Derived from [`DESIGN.md`](file:///d:/AI%20Project/Digital%20Dashboard/DESIGN.md), Digital Dash uses **"The Luminous Curator"** aesthetic:
- **The "No-Line" Rule:** Avoid harsh `1px solid` section borders; separate regions using surface luminance shifts (`surface` vs `surface_container_low`) and generous whitespace (`16px`–`32px`).
- **Glassmorphism & Tonal Depth:** Floating modals, drawers, and live-stream preview overlays use frosted glass (`70%–80%` opacity + `12px–20px` `backdrop-filter: blur()`).

---

## 2. Color Palette & Semantic Tokens

| Semantic Token | Hex / Value | Usage |
| :--- | :--- | :--- |
| `--background` | `#f8f9ff` | Cool alabaster base canvas (`web-cms`) |
| `--surface-container-lowest` | `#ffffff` | Lifted interactive cards & media tiles |
| `--surface-container-low` | `#f0f3ff` | Secondary sectioning & alternating list rows |
| `--primary` | `#24389c` | Deep Indigo primary brand accent |
| `--primary-container` | `#3f51b5` | Primary gradient endpoint (`135deg` from `--primary`) |
| `--on-surface` | `#0d1c2e` | Primary headline & body ink (never `#000000`) |
| `--on-surface-variant` | `#454652` | Secondary metadata & muted labels |
| `--outline-variant` | `rgba(197, 197, 212, 0.20)` | Ghost border fallback (max 20% opacity) |
| **Tier 1 Badge (Override)** | `#ef4444` / `bg-red-500/15 text-red-600` | Emergency / Company-wide broadcast indicator |
| **Tier 2 Badge (Circle)** | `#3b82f6` / `bg-blue-500/15 text-blue-600` | Regional Circle schedule indicator |
| **Tier 3 Badge (Subcenter)** | `#10b981` / `bg-emerald-500/15 text-emerald-600` | Local Subcenter schedule indicator |

---

## 3. Typography Scale
- **Display & Headlines (`Manrope`):** Tracking `-0.02em`, bold weights (`600`–`800`) for KPI counters and page headers.
- **Interface & Controls (`Inter`):** High-legibility sans for tables, form inputs, status chips, and uppercase `0.05em`-tracked primary CTA buttons.

---

## 4. Layout Grid, Spacing, & Component Contracts
- **Primary CTAs:** `border-radius: 0.75rem` (`rounded-xl`), `135deg` gradient (`#24389c` → `#3f51b5`), uppercase `Inter` label.
- **Glass Cards (Signage Previews):** `bg-white/80 backdrop-blur-md`, ambient indigo-tinted shadow (`blur >= 24px`, `4%–8%` opacity), `24px` vertical spacing.
- **Live Signage Preview Frame:** Outer bezel uses `surface_dim` with `surface_container_highest` (`40%` opacity) floating playback controls.
- **Dual CMS Variants:**
  - [`web-cms/`](file:///d:/AI%20Project/Digital%20Dashboard/web-cms): Full React 19 + Tailwind v4 rich dashboard.
  - [`web-cms-light/`](file:///d:/AI%20Project/Digital%20Dashboard/web-cms-light): Lightweight build optimized for low-bandwidth / cPanel static hosting.
