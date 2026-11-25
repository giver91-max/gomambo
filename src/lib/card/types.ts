/**
 * Shared shapes for the licence-photo pipeline (src/lib/card/*).
 *
 * Everything in this folder is plain TypeScript with no DOM access, so the
 * node tests in scripts/tests can run it directly (type stripping). House
 * rules that keep that working: `import type` for every type-only import, no
 * enums / namespaces / parameter properties, no "@/" aliases, and relative
 * imports without an extension.
 *
 * Coordinates are continuous image coordinates: pixel (i, j) covers
 * [i, i+1] × [j, j+1], so its centre is (i + 0.5, j + 0.5).
 */

export type Pt = { x: number; y: number };

export type Rect = { x: number; y: number; width: number; height: number };

/** Corners in the order top-left, top-right, bottom-right, bottom-left (clockwise on screen). */
export type Quad = [Pt, Pt, Pt, Pt];

export type Size = { width: number; height: number };

/** 8-bit luma. */
export type Gray = { width: number; height: number; data: Uint8Array };

/** Floating-point luma (intermediate results such as a blurred copy). */
export type GrayF = { width: number; height: number; data: Float32Array };

/** RGBA, shaped like ImageData so a canvas's getImageData() result can be passed straight in. */
export type Rgba = { width: number; height: number; data: Uint8ClampedArray };

/** A clockwise rotation in degrees. */
export type Rotation = 0 | 90 | 180 | 270;
