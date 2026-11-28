---
description: Quick-only Generate profile for reconstructing one or more source images into layered, editable PPTX slides.
---

# Image to PPTX Profile

> Quick-only Generate profile, not a top-level route. Normalize supplied images into the represented page roster, then rebuild each page as native text, identity-faithful source graphics, and independently placeable image layers. The visible result is the reference truth, but the output is not a screenshot skin: image content becomes the smallest useful background / foreground / subject stack, visible text is restored natively, and source graphics stay visually exact. No redesign, no Strategist, no confirmation.

**Trigger**: the user supplies raster visuals (approved mockups, rendered slides, contact sheets, flattened pages) and explicitly asks to restore the represented pages as a PPTX. Photos, illustrations, or moodboards used as resources for a new story do not activate it.

**Support boundary — no host image generation**: this environment has no host-native image generation or reference-image editing. Reconstruct every page from direct visual inspection: native text, native shapes, exact crops of the source, and deterministic redraws. Do not call `image_gen.py` or any provider backend to repaint a source region, and do not depend on a host image tool. A region that cannot be restored faithfully this way is `manual_required`.

**Hard rule — Quick only**: always load [`quick-generate.md`](./quick-generate.md), never `generate-pptx.md`, without the user saying "Quick"; skip Strategist, Confirm UI, template selection, Design Spec, lock, and the Default gate cadence. The main agent decides the reconstruction, prepares all resources, hand-authors SVG, runs Quick's checker gates, and exports.

**Hard rule — source surface, not template application**: stay in Quick free design; never install or apply a Brand/Style/Layout/Deck workspace — it would compete with the canonical page geometry. A reusable-system request routes to Create Template.

---

## 1. Routing and Output Boundary

| Request shape | Behavior |
|---|---|
| Image files represent pages that must become a final editable PPTX | This profile + Quick |
| One file contains several clearly separated slide frames | Split into the ordered roster first, then reconstruct each frame |
| Images are ordinary content assets or inspiration for a new deck | Ordinary Generate |
| Images should define a reusable workspace | [`create-template.md`](../create-template.md) |
| A semantic source PPTX exists and only its layout should improve | [`beautify-pptx.md`](./beautify-pptx.md) |

**Hard rule — mutually exclusive fidelity profiles**: Image to PPTX and Beautify never compose — Beautify preserves semantic PPTX content while redesigning layout; this profile preserves a rendered surface while rebuilding object and image-layer boundaries.

**Hard rule — flat final deck**: output stays `pptx_structure.mode: flat`. Pixels do not prove Master/Layout identity, placeholders, theme ancestry, hidden objects, notes, animations, chart data sources, or authoring history; never infer them.

---

## 2. Normalize Source Images into Pages

🚧 **GATE**: an ordered canonical page-image roster exists before any layer decision or SVG authoring.

| Source form | Normalization |
|---|---|
| One file, one complete page | One canonical page image |
| Several files, one page each | Preserve explicit or filename-natural order |
| Regular contact sheets | Split row-major with `slice_images.py --grid`, without alpha removal |
| Several non-grid page frames in one file | Record each visibly bounded bbox and crop it into a separate lossless page image |
| Ambiguous boundaries or order | Mark the roster blocked; never silently merge, drop, or reorder |

Archive originals under `sources/`; keep normalized pages under `images/source-pages/` or another project-local folder; never overwrite an original.

**Hard rule — one normalized frame, one slide**: frame count, not input-file count, owns slide count; every frame maps to one slide in order with its aspect ratio preserved; mixed aspect ratios block until one explicit whole-deck treatment is resolved.

**Mandatory — inspect every canonical page** once (ordinary image-resource inspection limits do not apply) for text, source graphics, scene regions, overlap, region-level source sufficiency, boundary completeness, occlusion, and the minimum useful layer stack; reopen only the current page or an unresolved region afterward.

---

## 3. Reconstruct by Content Family

Classify visible regions by what they are, not by how easy they are to crop.

| Content family | Default realization | Non-negotiable boundary |
|---|---|---|
| Editable text | `native_text` | Exact visible wording, line grouping, alignment, emphasis, approximate metrics; never bake slide text into generated images |
| Source graphic | `source_graphic` | Logos, icons, badges, ornaments preserve identity via exact vector, deterministic redraw, or sufficient source pixels; never a merely similar graphic and never a generated substitute |
| Data graphic | `native_chart`, `native_table`, or exact `source_graphic` | Every value, label, relationship, and geometry preserved; native only when legible enough to verify, otherwise exact crop/vector or `manual_required`; never generatively recreated |
| Simple exact geometry | `native_shape` | Only when fill, stroke, geometry, and layering match faithfully |
| Scene image | `image_layer` | Photos, people, characters, products, environments, textures, complex illustrations stay source-derived crops placed at their recorded geometry |
| Unreadable or unsafe region | `manual_required` | Block rather than invent wording, identity, values, or a different replacement |

**Hard rule — separate layer need from realization**: source clarity never decides whether a required editable, movable, or overlapping object becomes a separate layer, only how that layer is prepared. **Mandatory — assess source sufficiency per region** at final display size without a page-wide score: complete, cleanly separable, and sufficient → a source-derived crop or RGBA layer at the recorded geometry; contaminated, occluded, incomplete, or low-resolution → keep the best faithful source crop, or mark it `manual_required` when even the crop would misrepresent it; never repaint it with a generated image. Unverifiable identity, wording, values, or geometry → `manual_required`.

**Graphic identity is authoritative; source pixel bytes are not**: use an exact known vector when available; deterministically redraw a simple, fully legible graphic; reuse source pixels only when complete and sufficient at final size. A complex logo, icon, badge, ornament, or wordmark that is identifiable but too low-resolution stays an exact crop — never a generated reconstruction, mere interpolation, a brand redesign, a similar library icon, or invented identity. **Visible-surface authority**: preserve every legible string, number, label, relative position, crop, z-order, color relationship, and emphasis; never improve the layout, rewrite copy, correct claims through research, reveal invented semantics, or replace branded graphics.

---

## 4. Build the Minimum Useful Layer Stack

Decide per page the smallest stack that makes the intended objects independent; never split merely to maximize layer count, and never generate a layer. Typical bottom-to-top order: `base` (the source page cropped to the regions that are not covered by a separate object) → `subject-*` (independently movable cutouts taken from the source) → `source-graphic-*` (exact crops or deterministic redraws plus exact/native data graphics at their z-order) → `native-text-*` and exact native shapes. Where cutting an object out would leave a hole that cannot be filled from the source itself, keep that region in the base and place only the native text and graphics above it.

**Registered-group rule**: every layer cut from one page stays registered to that page's canvas; each crop keeps the geometry recorded from the source, and a full-canvas layer is never trimmed. Do not synthesize a clean background, inpaint hidden pixels, or derive one layer from another — this environment cannot regenerate what the source does not show. A region that must move independently but cannot be cut out cleanly stays in the base and is listed as `manual_required`.

**Batch non-overlapping objects**: when several source regions are cleanly separable and pairwise-disjoint, cut them into one sheet and slice it with `slice_images.py --grid ... --names ... --trim --alpha`, placing each result at its recorded bbox. Never generate a plate, and never put objects on an artificial flat key color to fake transparency. Overlapping regions or different z-orders stay separate crops, or remain in the base when a clean crop is impossible.

Place the base and every full-canvas layer at identical `x`, `y`, `width`, `height` with `no-crop` behavior. **Keep source resolution**: retained source pixels must stay sharp at final size; interpolation recovers no detail, and no tool here may invent the missing detail.

---

## 5. Source Evidence without a Quick Plan

Before deciding layers, write `<project_path>/analysis/reconstruction_inventory.json` recording only what is visibly present: original file and normalized page path; page order, source-frame bbox, SHA-256, pixel dimensions; visible regions with stable ids, bboxes, observed family (`text` / `graphic` / `image` / `unknown`), verbatim text where applicable, and confidence; observed sufficiency, boundary completeness, occlusion/contamination, and identity/data verifiability; overlap/z-order observations and unresolved evidence. No final layer choices, prompts, output filenames, or SVG bindings — those stay in active context plus required operational image evidence; context loss restarts the run. Low-confidence text, an uncertain boundary, or an unidentified branded/data graphic is unresolved evidence and blocks delivery.

---

## 6. Image Preparation

Prepare every layer from the source itself before SVG authoring: crop with `slice_images.py`, redraw simple geometry by hand, and restore text natively. Do not load the image-generation references and do not run `image_gen.py` — nothing in this profile is generated. A layer that cannot be cut or redrawn faithfully is `manual_required`; list it and continue with the faithful parts rather than inventing a replacement. Record each layer's source page/region, source hash, realization method (`crop` or `redraw`), output path/hash, and z-order; re-run `analyze_images.py` after assets change. A crop is usable only when its file exists, it has been inspected once, and it has been checked against the canonical page. Inspect the recomposed page once after all crops, graphics, shapes, and text are in place — mandatory fidelity validation, not resource reselection.

---

## 7. SVG Authoring and Release Gate

Follow Quick after normalization and preparation: hand-author pages serially from the base, registered layers, source graphics, native shapes, and native text, giving independently movable layers stable direct-root group ids for later animation.

**Forbidden — screenshot skin**: never use the complete source page as the sole full-slide picture with token editable text above it; the source page is comparison evidence, not a hidden backing layer.

| Final check | Required evidence |
|---|---|
| Page roster | Every normalized frame is one slide in order with the same canvas treatment |
| Native text | Every legible string/number present verbatim and editable |
| Source graphics | Identity and geometry preserved at adequate resolution; no substitute or unverified redesign |
| Data graphics | Every value and relationship native-and-verified or from an exact source asset; none generatively recreated |
| Layer registration | Generated layers share canvas/placement with no jumps, seams, halos, or crop drift |
| Visible fidelity | Subject identity, pose, crop, lighting, color relationships, and z-order preserved |
| Honest reconstruction | Every region that could not be cropped or redrawn faithfully is listed as `manual_required`; nothing was generated |
| Independent objects | Every layer requested for editing or animation is a distinct picture object (shared plates allowed for disjoint members) |
| Reference exclusion | Canonical full-page source images are not referenced or packaged as slide media |
| Package quality | Quick's lockless final checker and PPTX postflight pass |

If a crop drifts, re-cut it from the canonical source; never compensate by changing native text or graphics, and never flatten the whole page into one screenshot. A layer that still cannot be separated stays `manual_required` and is reported with the export.

```markdown
## ✅ Image to PPTX Complete
- [x] Source files normalized into the complete ordered roster
- [x] Visible text native and verbatim; source graphics identity-faithful and sharp
- [x] Required background / foreground / subject layers independent and registered; shared plates split into independent objects
- [x] Recombined pages match the references; canonical source images absent from slide media
- [x] Quick's SVG quality gate and PPTX postflight pass
- [ ] **Next**: Report the PPTX and identify native, exact-source, and AI-reconstructed objects
```
