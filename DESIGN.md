---
name: "Tandivue"
description: "Screen-first graphite workspace with mint signals."
colors:
  graphite: "#101214"
  panel: "#171a1d"
  border: "#2a2e32"
  text: "#edf0f2"
  muted: "#92999f"
  signal-mint: "#bcf49b"
  button: "#23272b"
  button-hover: "#30363b"
  primary-ink: "#17200f"
  primary-hover: "#d0ffb4"
typography:
  headline: {"fontSize":"32px","fontWeight":550,"letterSpacing":"-1.2px"}
  body: {"fontFamily":"'Segoe UI', Arial, sans-serif","fontSize":"14px","fontWeight":400}
  action: {"fontSize":"12px","fontWeight":600}
  label: {"fontSize":"12px"}
  field: {"fontSize":"11px"}
  meta: {"fontSize":"10px"}
rounded:
  chip: "5px"
  field: "6px"
  control: "7px"
  panel: "11px"
spacing:
  inline: "8px"
  panel: "20px"
  grid: "22px"
components:
  button-default: {"backgroundColor":"{colors.button}","textColor":"{colors.text}","rounded":"{rounded.control}","padding":"10px 14px"}
  button-default-hover: {"backgroundColor":"{colors.button-hover}"}
  button-primary: {"backgroundColor":"{colors.signal-mint}","textColor":"{colors.primary-ink}","typography":"{typography.action}","rounded":"{rounded.control}","padding":"12px 17px"}
  button-primary-hover: {"backgroundColor":"{colors.primary-hover}"}
  button-stage: {"backgroundColor":"#e1e8e1","textColor":"#1b241b","padding":"10px 15px"}
  navigation-active: {"backgroundColor":"#252b26","textColor":"#d7f5c4","padding":"12px"}
  host-field: {"backgroundColor":"#111714","textColor":"white","typography":"{typography.field}","rounded":"{rounded.field}","padding":"10px"}
  status-chip: {"textColor":"#b6bdc3","typography":"{typography.meta}","rounded":"{rounded.chip}","padding":"4px 8px"}
  panel: {"backgroundColor":"{colors.panel}","rounded":"{rounded.panel}"}
---

# Design System: Tandivue

## Overview

**Creative North Star: "The screen is the main visual."**

Graphite canvas, narrow navigation, expansive stage, compact inspector. Copy is left-aligned except centered empty states. This records the existing web UI, not Windows-native styling or a redesign.

**Key Characteristics:**
- Tonal surfaces, thin borders, restrained mint.
- System type and explicit permission states.

## Colors

### Primary
Signal mint marks sharing, focus, and link hover; primary-ink contrasts on mint.

### Neutral
Graphite is the canvas; panel is lighter. Border separates regions. Text/muted establish hierarchy. Button tokens are neutral fills. Errors use (#372322)/(#77443e); destructive text uses (#efaaa8).

**The State Truth Rule.** Show real session state, not decorative activity.

## Typography

All roles inherit the body font stack, including endpoints: no monospace font is implemented. Headline becomes (27px) at or below (1150px). Empty titles use (20px, weight 500); section headings (13px, weight 600). Paragraph line-height is (1.65); descriptions commonly use (11-12px).

## Layout

Desktop: sidebar/main offset (238px), header (78px), content max-width (1500px), padding (46px 40px 0). The grid has a fluid stage, inspector (300px), and grid-token gap. Panel headers are (54px); session padding is (22px 18px).

- At or above (1500px): stage (480px) high; ordinary desktop stage (420px).
- At or below (1150px): sidebar (200px), inspector (270px), gutters (24px).
- At or below (900px): icon rail (70px), stacked panels, stage (380px).
- At or below (550px): no sidebar/offset, header (60px), gutters (18px), stage (330px), stacked benefits.

The guest canvas preserves aspect ratio; its top toolbar narrows to (95%) on mobile.

## Elevation & Depth

Panels are shadow-free; tones and borders supply depth. Only the monitor illustration has shadow (0 12px 35px #0003). Gradients belong to the stage, illustration, and host note. Toolbar opacity moves from (0.3) to (1) on hover/focus-within over (0.2s); reduced motion removes transitions.

## Shapes

Use recorded radii and borders (1px). Exceptions: setup container (10px), permission tile (8px), toolbar (12px), illustration (22px). Dots and toggle thumbs are circular.

## Components

Buttons retain variant padding, icon gap (8px), and disabled opacity (0.4) with not-allowed cursor. Focus uses a mint outline (2px), offset (4px); the read-only share input currently suppresses its own outline.

Navigation is full-width and left-aligned, transparent at rest; active items retain neutral hover. Panels clip content; padding belongs to header/body. Host inputs and smaller read-only share fields are distinct treatments. Outlined chips supplement text; permissions retain explicit View only/Control allowed wording and real disabled states.

The sidecar contains seven self-contained component previews with actual hover/focus/disabled CSS where applicable; it also records the shadow, motion, and breakpoints.

## Do's and Don'ts

### Do
- Do preserve the screen-first stage, compact inspector, and responsive rail.
- Do keep permission, connection, and guest information truthful.

### Don't
- Don't add simulated viewers, live metrics, or fabricated activity.
- Don't invent monospace endpoints or infer native styling from this web capture.
- Don't spread shadows, gradients, pills, or mint fills indiscriminately.
