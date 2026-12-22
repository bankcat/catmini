import type { LightingSettings } from '../types';

/**
 * Generates a real-time CSS filter string for the live camera <video> preview
 * approximating EV, Highlights, and Shadows.
 */
export function getPreviewFilter(settings: LightingSettings): string {
  const brightness = Math.pow(2, settings.ev * 0.45);
  // Lifting shadows (+1) and pulling highlights (-1) reduces overall contrast slightly
  // while boosting perceived dynamic range.
  const contrastDelta = (settings.highlights - settings.shadows) * 0.06;
  const contrast = Math.max(0.6, Math.min(1.5, 1 + contrastDelta));
  return `brightness(${brightness.toFixed(3)}) contrast(${contrast.toFixed(3)})`;
}

/**
 * Applies EV, Highlights, and Shadows tone-mapping directly to a Canvas 2D context
 * so the saved JPEG has the exact lighting adjustments baked in.
 */
export function applyLightingToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  settings: LightingSettings
): void {
  const { ev, highlights, shadows } = settings;
  if (ev === 0 && highlights === 0 && shadows === 0) return;

  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;

  const evGain = Math.pow(2, ev * 0.65);
  // Precompute 256-entry LUT per channel? Since highlights/shadows depend on luminance,
  // we compute per-pixel luminance and apply a smooth curve.
  const shadowStrength = shadows * 0.35;
  const highlightStrength = highlights * 0.35;

  for (let i = 0; i < data.length; i += 4) {
    let r = (data[i] / 255) * evGain;
    let g = (data[i + 1] / 255) * evGain;
    let b = (data[i + 2] / 255) * evGain;

    // Perceived luminance
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const clampedLum = Math.max(0, Math.min(1, lum));

    // Smooth weights: shadows affect darks (1 - lum)^2, highlights affect brights (lum)^2
    const shadowWeight = Math.pow(1 - clampedLum, 2);
    const highlightWeight = Math.pow(clampedLum, 2);

    const delta = shadowStrength * shadowWeight + highlightStrength * highlightWeight;
    const scale = lum > 0.001 ? Math.max(0, lum + delta) / lum : 1 + delta;

    r = Math.max(0, Math.min(1, r * scale));
    g = Math.max(0, Math.min(1, g * scale));
    b = Math.max(0, Math.min(1, b * scale));

    data[i] = Math.round(r * 255);
    data[i + 1] = Math.round(g * 255);
    data[i + 2] = Math.round(b * 255);
  }

  ctx.putImageData(imageData, 0, 0);
}
