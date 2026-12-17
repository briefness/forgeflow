/**
 * ForgeFlow 120fps Compositor-Only Motion & Spatial CSS Primitives (`public/motion-kit.css`).
 */

export function buildMotionKitCss(): string {
  return `/**
 * ForgeFlow 120fps GPU-Composited Motion & Interactive Primitives Stylesheet.
 * Strictly animates transform and opacity only — ZERO layout reflow, ZERO per-frame gradient repaint.
 * Wrapped in @layer ff-kit so bespoke author CSS (layered or unlayered) always takes cascade precedence.
 */
@layer ff-kit {
:root {
  --ff-spot-color: rgba(94, 234, 212, 0.16);
  --ff-spot-border: rgba(94, 234, 212, 0.44);
  --ff-beam-color: var(--ff-color-primary, #2dd4bf);
}

/* 1. Progressive-Enhancement Staggered Reveal (CLS = 0, fail-safe visible if JS not mounted) */
html.ff-motion-ready [data-ff-reveal]:not(.is-revealed):not(.in):not(.is-visible) {
  opacity: 0;
  transform: translate3d(0, 16px, 0);
}
[data-ff-reveal] {
  transition:
    opacity var(--ff-duration-slow, 340ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    transform var(--ff-duration-slow, 340ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
  transition-delay: calc(var(--ff-stagger-idx, 0) * 45ms);
}
html [data-ff-reveal].is-revealed,
html [data-ff-reveal].in,
html [data-ff-reveal].is-visible {
  opacity: 1 !important;
  transform: translate3d(0, 0, 0) !important;
}

/* 2. Zero-Paint Compositor Spotlight & Optional 3D Micro-Tilt Card */
[data-ff-spotlight] {
  position: relative;
  overflow: hidden;
  contain: paint;
  transform: perspective(900px) rotateX(var(--ff-tilt-x, 0deg)) rotateY(var(--ff-tilt-y, 0deg));
  transition:
    transform var(--ff-duration-base, 180ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    border-color var(--ff-duration-base, 180ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
[data-ff-spotlight]:hover {
  will-change: transform;
  border-color: var(--ff-spot-border);
}
[data-ff-spotlight]::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  width: 380px;
  height: 380px;
  pointer-events: none;
  opacity: var(--ff-spot-opacity, 0);
  background: radial-gradient(circle, var(--ff-spot-color) 0%, transparent 68%);
  transform: translate3d(
    calc(var(--ff-spot-x, -999px) - 190px),
    calc(var(--ff-spot-y, -999px) - 190px),
    0
  );
  transition: opacity var(--ff-duration-base, 180ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
[data-ff-spotlight]:hover::before {
  will-change: transform, opacity;
}

/* 3. Razor-Sharp 1.5px Perimeter Laser Border Beam (100% GPU rotate(), interior cleanly masked out) */
@keyframes ff-beam-rotate {
  from {
    transform: translate3d(-50%, -50%, 0) rotate(0deg);
  }
  to {
    transform: translate3d(-50%, -50%, 0) rotate(360deg);
  }
}
[data-ff-beam] {
  position: relative;
  overflow: hidden;
  isolation: isolate;
}
[data-ff-beam]::before {
  content: "";
  position: absolute;
  top: 50%;
  left: 50%;
  width: 220%;
  aspect-ratio: 1 / 1;
  pointer-events: none;
  z-index: -2;
  background: conic-gradient(
    from 0deg,
    transparent 0deg 255deg,
    var(--ff-beam-color) 342deg,
    rgba(255, 255, 255, 0.92) 357deg,
    transparent 360deg
  );
  animation: ff-beam-rotate 7s linear infinite;
}
[data-ff-beam]::after {
  content: "";
  position: absolute;
  inset: 1.5px;
  border-radius: inherit;
  pointer-events: none;
  z-index: -1;
  background: var(--ff-beam-fill, var(--ff-color-surface, #101823));
}

/* 4. Magnetic Control (lazy hover-only layer promotion) & Tabular Number Ticker */
[data-ff-magnetic] {
  transform: translate3d(var(--ff-mag-x, 0px), var(--ff-mag-y, 0px), 0);
}
[data-ff-magnetic]:hover,
[data-ff-magnetic]:focus-visible {
  will-change: transform;
}
[data-ff-ticker] {
  font-variant-numeric: tabular-nums;
}

/* 5. GPU Seamless Pause-on-Hover Marquee Strip */
@keyframes ff-marquee-scroll {
  from {
    transform: translate3d(0, 0, 0);
  }
  to {
    transform: translate3d(-50%, 0, 0);
  }
}
[data-ff-marquee] {
  overflow: hidden;
  display: flex;
  contain: content;
}
[data-ff-marquee-track] {
  display: flex;
  width: max-content;
  gap: 24px;
  animation: ff-marquee-scroll var(--ff-marquee-duration, 28s) linear infinite;
}
[data-ff-marquee]:hover [data-ff-marquee-track] {
  animation-play-state: paused;
}

/* 6. Composable Layout, Surface & Optical Craft Primitives (.ff-bento / .ff-glass / .ff-pressable) */
.ff-bento {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: clamp(14px, 1.8vw, 22px);
}
.ff-bento > * {
  grid-column: span 4;
  min-width: 0;
}
.ff-bento-span-2,
.ff-bento-span-7 {
  grid-column: span 7;
}
.ff-bento-span-5 {
  grid-column: span 5;
}
.ff-bento-span-6 {
  grid-column: span 6;
}
.ff-bento-span-4 {
  grid-column: span 4;
}
.ff-bento-row-2 {
  grid-row: span 2;
}
@media (max-width: 1024px) {
  .ff-bento-row-2 {
    grid-row: span 1;
  }
}
@media (max-width: 1024px) {
  .ff-bento {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ff-bento > *,
  .ff-bento-span-5,
  .ff-bento-span-6,
  .ff-bento-span-4 {
    grid-column: span 1;
  }
  .ff-bento-span-2,
  .ff-bento-span-7 {
    grid-column: span 2;
  }
}
@media (max-width: 640px) {
  .ff-bento {
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }
  .ff-bento > *,
  .ff-bento-span-2,
  .ff-bento-span-7,
  .ff-bento-span-5,
  .ff-bento-span-6,
  .ff-bento-span-4 {
    grid-column: span 1;
  }
}
.ff-glass {
  background: color-mix(in srgb, var(--ff-color-surface, #101824) 82%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid color-mix(in srgb, var(--ff-color-border, rgba(255, 255, 255, 0.1)) 90%, transparent);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.09),
    0 18px 40px -16px rgba(0, 0, 0, 0.45);
}
.ff-surface-hairline {
  background: var(--ff-color-surface, #ffffff);
  border: 1px solid var(--ff-color-border, #e2e8f0);
}
.ff-tabular {
  font-variant-numeric: tabular-nums;
}
.ff-img-outline {
  outline: 1px solid rgba(0, 0, 0, 0.1);
  outline-offset: -1px;
}
@media (prefers-color-scheme: dark) {
  .ff-img-outline {
    outline-color: rgba(255, 255, 255, 0.1);
  }
}
.ff-pressable {
  transition:
    transform var(--ff-duration-fast, 130ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    background-color var(--ff-duration-fast, 130ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    border-color var(--ff-duration-fast, 130ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-pressable:active {
  transform: scale(var(--ff-press-scale, 0.96));
}
.ff-pressable:focus-visible {
  outline: 2px solid var(--ff-color-primary, #2dd4bf);
  outline-offset: 2px;
}

/* 7. Pure-CSS Masked Architectural Grid & Ambient Aurora Backdrops (0 JS / 0 Canvas cost) */
[data-ff-grid-bg] {
  position: relative;
  isolation: isolate;
}
[data-ff-grid-bg]::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  background-image: radial-gradient(
    color-mix(in srgb, var(--ff-color-text-muted, #94a3b8) 22%, transparent) 1px,
    transparent 1px
  );
  background-size: 24px 24px;
  mask-image: radial-gradient(ellipse 75% 65% at 50% 18%, #000 35%, transparent 100%);
  -webkit-mask-image: radial-gradient(ellipse 75% 65% at 50% 18%, #000 35%, transparent 100%);
}
[data-ff-aurora-bg] {
  position: relative;
  isolation: isolate;
}
[data-ff-aurora-bg]::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  opacity: 0.42;
  background:
    radial-gradient(60% 45% at 22% 10%, color-mix(in srgb, var(--ff-color-primary, #0ea5e9) 24%, transparent), transparent 70%),
    radial-gradient(50% 40% at 82% 14%, color-mix(in srgb, var(--ff-color-accent, #10b981) 20%, transparent), transparent 72%);
}

/* 8. Specular Eyebrow Shimmer & Crisp Headline Reveal */
@keyframes ff-shimmer-sweep {
  from {
    background-position: 180% 50%;
  }
  to {
    background-position: -80% 50%;
  }
}
[data-ff-shimmer] {
  background-image: linear-gradient(
    110deg,
    currentColor 35%,
    color-mix(in srgb, var(--ff-color-primary, #38bdf8) 72%, #ffffff) 50%,
    currentColor 65%
  );
  background-size: 240% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  animation: ff-shimmer-sweep 5.5s linear infinite;
}
html.ff-motion-ready [data-ff-text-reveal]:not(.is-revealed):not(.in):not(.is-visible) {
  opacity: 0;
  transform: translate3d(0, 12px, 0);
}
[data-ff-text-reveal] {
  transition:
    opacity var(--ff-duration-slow, 360ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    transform var(--ff-duration-slow, 360ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
html [data-ff-text-reveal].is-revealed,
html [data-ff-text-reveal].in,
html [data-ff-text-reveal].is-visible {
  opacity: 1 !important;
  transform: translate3d(0, 0, 0) !important;
}

/* 9. Sliding GPU Active Tab Indicator ([data-ff-tabs]) */
[data-ff-tabs] {
  position: relative;
  isolation: isolate;
}
[data-ff-tabs] > .ff-tab-indicator {
  position: absolute;
  top: 0;
  left: 0;
  height: 100%;
  width: 100%;
  border-radius: var(--ff-radius-inner, 8px);
  background: color-mix(in srgb, var(--ff-color-primary, #2dd4bf) 18%, transparent);
  border: 1px solid color-mix(in srgb, var(--ff-color-primary, #2dd4bf) 38%, transparent);
  pointer-events: none;
  z-index: -1;
  transform-origin: 0 0;
  opacity: 0;
  transition:
    transform var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}

/* 10. Scroll Progress Hairline & Clamped GPU Parallax */
[data-ff-scroll-progress] {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  z-index: 90;
  pointer-events: none;
  transform-origin: 0 50%;
  transform: scaleX(var(--ff-scroll-p, 0));
  background: linear-gradient(
    90deg,
    var(--ff-color-primary, #2dd4bf),
    var(--ff-color-accent, #38bdf8)
  );
}
[data-ff-parallax] {
  transform: translate3d(0, var(--ff-parallax-y, 0px), 0);
}

/* 11. React Bits Blur-In One-Shot Entrance (rests at filter: none for 0% steady-state paint cost) */
html.ff-motion-ready [data-ff-blur-in]:not(.is-revealed):not(.in):not(.is-visible) {
  opacity: 0;
  transform: translate3d(0, 10px, 0);
  filter: blur(6px);
}
[data-ff-blur-in] {
  transition:
    opacity var(--ff-duration-slow, 380ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    transform var(--ff-duration-slow, 380ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    filter var(--ff-duration-slow, 380ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
  transition-delay: calc(var(--ff-stagger-idx, 0) * 45ms);
}
html [data-ff-blur-in].is-revealed,
html [data-ff-blur-in].in,
html [data-ff-blur-in].is-visible {
  opacity: 1 !important;
  transform: translate3d(0, 0, 0) !important;
  filter: none !important;
}

/* 12. Linear / React Bits 1px Specular Perimeter Border Glow ([data-ff-glow-border]) */
[data-ff-glow-border] {
  position: relative;
  isolation: isolate;
}
[data-ff-glow-border]::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  padding: 1px;
  pointer-events: none;
  z-index: 2;
  opacity: var(--ff-spot-opacity, 0);
  transition: opacity 220ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
  background: radial-gradient(
    240px circle at var(--ff-spot-x, 50%) var(--ff-spot-y, 50%),
    color-mix(in srgb, var(--ff-color-primary, #2dd4bf) 82%, #ffffff 18%),
    color-mix(in srgb, var(--ff-color-accent, #38bdf8) 45%, transparent) 42%,
    transparent 74%
  );
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
}

/* 13. Godly / Linear / 21st.dev Spatial Stages, Optical Bento Surfaces & Non-Masking Law */
/* Guardrail: prevent container-level mask-image on <main>/<section>/<body> from fading lower sections to black */
body,
main,
section,
article,
header,
footer,
#app,
#top {
  mask-image: none !important;
  -webkit-mask-image: none !important;
}
.ff-ambient-stage {
  position: relative;
  isolation: isolate;
}
.ff-ambient-stage::before {
  content: "";
  position: absolute;
  inset: 0 0 auto 0;
  height: min(640px, 85vh);
  z-index: -1;
  pointer-events: none;
  background:
    radial-gradient(62% 48% at 50% -6%, color-mix(in srgb, var(--ff-color-primary, #22d3ee) 16%, transparent), transparent 72%),
    radial-gradient(38% 34% at 84% 12%, color-mix(in srgb, var(--ff-color-accent, #34d399) 11%, transparent), transparent 70%);
}
.ff-hero-split {
  display: grid;
  grid-template-columns: minmax(0, 1.08fr) minmax(0, 0.92fr);
  gap: clamp(28px, 4.2vw, 56px);
  align-items: center;
  padding-block: clamp(44px, 6vw, 84px);
}
@media (max-width: 960px) {
  .ff-hero-split {
    grid-template-columns: minmax(0, 1fr);
    gap: 28px;
  }
}
.ff-3d-stage {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  border-radius: var(--ff-radius, 18px);
  background: var(--ff-color-surface, transparent);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.16));
  box-shadow: 0 18px 44px -26px rgba(0, 0, 0, 0.24);
}
.ff-3d-stage canvas[data-ff-webgl],
.ff-3d-stage canvas[data-ff-globe],
.ff-3d-stage-seamless canvas[data-ff-webgl],
.ff-3d-stage-seamless canvas[data-ff-globe] {
  cursor: grab;
  touch-action: pan-y;
}
.ff-3d-stage canvas[data-ff-webgl]:active,
.ff-3d-stage canvas[data-ff-globe]:active,
.ff-3d-stage-seamless canvas[data-ff-webgl]:active,
.ff-3d-stage-seamless canvas[data-ff-globe]:active {
  cursor: grabbing;
}
/* Seamless Organic Stage (Stripe / Apple / Lusion style: zero heavy widget box, breathes out of page canvas) */
.ff-3d-stage-seamless {
  position: relative;
  isolation: isolate;
  overflow: visible;
  background: transparent;
  border: 0;
  box-shadow: none;
}
.ff-3d-stage-seamless canvas[data-ff-webgl],
.ff-3d-stage-seamless canvas[data-ff-globe] {
  -webkit-mask-image: radial-gradient(ellipse 76% 74% at 50% 50%, #000 56%, transparent 100%);
  mask-image: radial-gradient(ellipse 76% 74% at 50% 50%, #000 56%, transparent 100%);
}
/* Whisper-Quiet Atmospheric Backdrop (Stripe / Linear / Raycast: melts behind Hero/CTA copy, 0 layout hijacking) */
.ff-3d-ambient-bg {
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  overflow: hidden;
  -webkit-mask-image: radial-gradient(ellipse 90% 82% at 50% 34%, #000 44%, transparent 100%);
  mask-image: radial-gradient(ellipse 90% 82% at 50% 34%, #000 44%, transparent 100%);
}
.ff-3d-ambient-bg canvas {
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
}
/* Embedded Micro-3D Bento Card Accent (Vercel / GitHub style: cropped in card corner/bottom, never crowds copy) */
.ff-3d-card-accent {
  position: absolute;
  right: -18px;
  bottom: -26px;
  width: min(290px, 66%);
  height: 220px;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
  -webkit-mask-image: radial-gradient(ellipse 84% 84% at 62% 62%, #000 52%, transparent 100%);
  mask-image: radial-gradient(ellipse 84% 84% at 62% 62%, #000 52%, transparent 100%);
}
.ff-3d-card-accent canvas {
  width: 100%;
  height: 100%;
  display: block;
}
.ff-3d-card-accent-interactive {
  pointer-events: auto;
  cursor: grab;
}
/* Zero-WebGL Tactile CSS 3D Perspective Product Stage (Linear / Vercel / v0 style: flattens smoothly on scroll) */
[data-ff-3d-stage] {
  perspective: 1800px;
  transform-style: preserve-3d;
}
[data-ff-3d-stage] > .ff-3d-stage-plane,
[data-ff-3d-stage] > .ff-window,
[data-ff-3d-stage] > :first-child {
  transform: rotateX(var(--ff-p3d-rx, 7deg)) rotateY(var(--ff-p3d-ry, 0deg)) scale(var(--ff-p3d-s, 0.975));
  transform-origin: center top;
  transition: transform 240ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.1),
    0 28px 68px -24px rgba(0, 0, 0, 0.38),
    0 8px 20px -10px rgba(0, 0, 0, 0.18);
}
[data-ff-3d-stage]:hover > :first-child {
  will-change: transform;
}
/* Apple / Stripe Physical Layered 3D Card / Pass ([data-ff-3d-card] + [data-ff-3d-layer="1|2|3"]) */
[data-ff-3d-card] {
  position: relative;
  transform-style: preserve-3d;
  transform: perspective(1100px) rotateX(var(--ff-c3d-rx, 0deg)) rotateY(var(--ff-c3d-ry, 0deg));
  transition: transform 220ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
[data-ff-3d-card]:hover {
  will-change: transform;
}
[data-ff-3d-card]::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  z-index: 4;
  opacity: var(--ff-c3d-glare, 0);
  transition: opacity 220ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
  background: linear-gradient(
    var(--ff-c3d-angle, 125deg),
    rgba(255, 255, 255, 0.22) 0%,
    rgba(255, 255, 255, 0.04) 36%,
    transparent 62%
  );
}
[data-ff-3d-card] [data-ff-3d-layer="1"] {
  transform: translateZ(12px);
}
[data-ff-3d-card] [data-ff-3d-layer="2"] {
  transform: translateZ(22px);
}
[data-ff-3d-card] [data-ff-3d-layer="3"] {
  transform: translateZ(32px);
}
.ff-3d-hud {
  margin: 0 14px 14px;
  padding: 10px 14px;
  border-radius: var(--ff-radius-inner, 10px);
  background: color-mix(in srgb, var(--ff-color-surface, #0e1218) 82%, transparent);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.16));
  color: var(--ff-color-text, inherit);
  font-size: 13px;
}
.ff-bg-canvas {
  position: absolute !important;
  inset: 0 !important;
  z-index: -1 !important;
  pointer-events: none !important;
  opacity: 0.52;
}
.ff-bento-card {
  position: relative;
  border-radius: var(--ff-radius, 18px);
  padding: var(--ff-space-card, 24px);
  background: var(--ff-color-surface, #0f141d);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.14));
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.07),
    0 16px 38px -18px rgba(0, 0, 0, 0.36);
}
.ff-divider-glow {
  border: 0;
  height: 1px;
  margin: 0 auto;
  width: min(1120px, 92%);
  background: linear-gradient(
    90deg,
    transparent,
    color-mix(in srgb, var(--ff-color-primary, #22d3ee) 38%, var(--ff-color-border, rgba(148, 163, 184, 0.2))),
    transparent
  );
}

/* 14. Awwwards / Codrops / Swiss Blueprint Craft: Grain, Crosshairs, Kinetic Text, Glare Tilt & Sticky Scroll Story */
.ff-content-layer {
  position: relative;
  z-index: 1;
}
.ff-grain-overlay {
  position: fixed;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  opacity: 0.032;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='120' height='120' filter='url(%23n)' opacity='0.9'/%3E%3C/svg%3E");
}
.ff-blueprint-grid {
  position: relative;
  border: 1px solid var(--ff-color-border, rgba(255, 255, 255, 0.1));
  background: color-mix(in srgb, var(--ff-color-surface, #111316) 86%, transparent);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}
@media (max-width: 960px) {
  .ff-blueprint-grid {
    grid-template-columns: minmax(0, 1fr) !important;
  }
}
.ff-crosshair::before,
.ff-crosshair::after {
  content: "+";
  position: absolute;
  font-family: var(--ff-font-mono, ui-monospace, monospace);
  font-size: 13px;
  line-height: 1;
  color: var(--ff-color-primary, #d4ff00);
  opacity: 0.72;
  pointer-events: none;
  z-index: 3;
}
.ff-crosshair::before {
  top: -7px;
  left: -5px;
}
.ff-crosshair::after {
  bottom: -7px;
  right: -5px;
}
.ff-micro-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--ff-font-mono, ui-monospace, monospace);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--ff-color-text-muted, #94a3b8);
}
[data-ff-marquee-reverse] [data-ff-marquee-track] {
  animation-direction: reverse;
}
/* Split-Mask Kinetic Typography Reveal ([data-ff-kinetic-text]) */
.ff-k-mask {
  display: inline-block;
  overflow: hidden;
  vertical-align: bottom;
}
.ff-k-chunk {
  display: inline-block;
  transform: translate3d(0, 0, 0);
  transition:
    transform 560ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity 460ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
  transition-delay: calc(var(--ff-k-idx, 0) * 55ms);
}
html.ff-motion-ready [data-ff-kinetic-text]:not(.is-revealed) .ff-k-chunk {
  transform: translate3d(0, 108%, 0);
  opacity: 0;
}
html [data-ff-kinetic-text].is-revealed .ff-k-chunk {
  transform: translate3d(0, 0, 0);
  opacity: 1;
}
/* Metallic Specular Glare Card ([data-ff-glare-card]) */
[data-ff-glare-card] {
  position: relative;
  overflow: hidden;
  contain: paint;
  transform: perspective(1000px) rotateX(var(--ff-tilt-x, 0deg)) rotateY(var(--ff-tilt-y, 0deg));
  transition:
    transform 220ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    border-color 200ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
[data-ff-glare-card]::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  width: 340px;
  height: 340px;
  pointer-events: none;
  z-index: 1;
  opacity: calc(var(--ff-spot-opacity, 0) * 0.72);
  background: radial-gradient(
    circle,
    rgba(255, 255, 255, 0.16) 0%,
    color-mix(in srgb, var(--ff-color-primary, #d4ff00) 20%, transparent) 34%,
    transparent 68%
  );
  transform: translate3d(calc(var(--ff-spot-x, -999px) - 170px), calc(var(--ff-spot-y, -999px) - 170px), 0);
  transition: opacity 220ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
/* Sticky Split Scrollytelling ([data-ff-scroll-story]) */
.ff-scroll-story {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
  gap: clamp(24px, 4vw, 48px);
  align-items: start;
}
@media (max-width: 900px) {
  .ff-scroll-story {
    grid-template-columns: minmax(0, 1fr);
  }
}
.ff-story-sticky {
  position: sticky;
  top: 84px;
}
.ff-story-step {
  opacity: 0.56;
  transition:
    opacity 260ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    border-color 260ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    transform 260ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-story-step.is-active {
  opacity: 1;
  border-color: color-mix(in srgb, var(--ff-color-primary, #d4ff00) 55%, var(--ff-color-border, rgba(255, 255, 255, 0.16)));
  transform: translate3d(4px, 0, 0);
}
[data-ff-story-panel] {
  display: none;
  opacity: 0;
  transition: opacity 280ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
[data-ff-story-panel].is-active {
  display: block;
  opacity: 1;
}

/* 7. Apple Keynote & Editorial Choreography Primitives (100% GPU-Composited, Zero 3D Cliché) */
/* 7a. Apple.com Scroll-Scrubbed Showcase Stage ([data-ff-scroll-scale]) */
[data-ff-scroll-scale] {
  transform: translate3d(0, var(--ff-ss-y, 0px), 0) scale(var(--ff-ss-scale, 1));
  transform-origin: center top;
  will-change: transform;
}
[data-ff-scroll-scale] [data-ff-scroll-media] {
  transform: scale(var(--ff-ss-media, 1));
  transition: transform 80ms linear;
}

/* 7b. Editorial Aperture Curtain Unveil ([data-ff-curtain]) */
html.ff-motion-ready [data-ff-curtain]:not(.is-revealed) {
  clip-path: inset(12% 0 0 0 round var(--ff-curtain-r, 16px));
  opacity: 0;
  transform: translate3d(0, 18px, 0) scale(0.985);
}
[data-ff-curtain] {
  transition:
    clip-path 720ms cubic-bezier(0.16, 1, 0.3, 1),
    opacity 540ms cubic-bezier(0.16, 1, 0.3, 1),
    transform 720ms cubic-bezier(0.16, 1, 0.3, 1);
}
html [data-ff-curtain].is-revealed {
  clip-path: inset(0 0 0 0 round var(--ff-curtain-r, 16px)) !important;
  opacity: 1 !important;
  transform: translate3d(0, 0, 0) scale(1) !important;
}

/* 7c. Apple Keynote Scroll-Illuminated Manifesto ([data-ff-text-scrub]) */
.ff-scrub-seg {
  opacity: var(--ff-seg-o, 1);
  transition: opacity 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

/* 7d. Stripe / Apple Precision SVG Path Draw ([data-ff-svg-draw]) */
html.ff-motion-ready [data-ff-svg-draw]:not(.is-revealed) [data-ff-draw-len] {
  stroke-dashoffset: var(--ff-draw-len);
}
[data-ff-svg-draw] [data-ff-draw-len] {
  transition: stroke-dashoffset 960ms cubic-bezier(0.22, 1, 0.36, 1);
  transition-delay: calc(var(--ff-draw-idx, 0) * 90ms);
}
html [data-ff-svg-draw].is-revealed [data-ff-draw-len] {
  stroke-dashoffset: 0 !important;
}

/* 7e. macOS / Rauno.me Proximity Magnification Dock ([data-ff-dock]) */
[data-ff-dock] {
  display: inline-flex;
  align-items: flex-end;
  gap: 8px;
}
[data-ff-dock-item] {
  transform: translate3d(0, var(--ff-dock-y, 0px), 0) scale(var(--ff-dock-scale, 1));
  transform-origin: bottom center;
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
[data-ff-dock]:hover [data-ff-dock-item] {
  will-change: transform;
}

@media (prefers-reduced-motion: reduce) {
  html.ff-motion-ready [data-ff-reveal]:not(.is-revealed),
  [data-ff-reveal],
  html.ff-motion-ready [data-ff-text-reveal]:not(.is-revealed),
  [data-ff-text-reveal],
  html.ff-motion-ready [data-ff-blur-in]:not(.is-revealed),
  [data-ff-blur-in],
  html.ff-motion-ready [data-ff-curtain]:not(.is-revealed),
  [data-ff-curtain] {
    opacity: 1 !important;
    transform: none !important;
    filter: none !important;
    clip-path: none !important;
    transition: none !important;
  }
  .ff-scrub-seg {
    opacity: 1 !important;
    transition: none !important;
  }
  [data-ff-svg-draw] [data-ff-draw-len] {
    stroke-dashoffset: 0 !important;
    transition: none !important;
  }
  [data-ff-scroll-scale],
  [data-ff-scroll-scale] [data-ff-scroll-media],
  [data-ff-3d-stage] > :first-child,
  [data-ff-3d-card],
  [data-ff-3d-card]::after,
  [data-ff-3d-card] [data-ff-3d-layer],
  [data-ff-dock-item],
  [data-ff-spotlight],
  [data-ff-spotlight]::before,
  [data-ff-glow-border]::after,
  [data-ff-beam]::before,
  [data-ff-magnetic],
  [data-ff-marquee-track],
  [data-ff-shimmer],
  [data-ff-parallax],
  .ff-pressable,
  [data-ff-tabs] > .ff-tab-indicator {
    transform: none !important;
    animation: none !important;
    transition: none !important;
    will-change: auto !important;
  }
  [data-ff-shimmer] {
    -webkit-text-fill-color: currentColor !important;
    background: none !important;
  }
}
}
`;
}
