/**
 * Optional NVIDIA NIM connector decisions (pure logic).
 *
 * Research facts (2027-01-01): Studio Voice NIM enhances speech to studio
 * quality at ~2.3–3.7 GB VRAM, but it runs on Linux + Docker + NVIDIA
 * Container Toolkit and its optimized-GPU list does not include RTX 3080.
 * TTS/ASR NIMs need 16 GB+ VRAM — over this app's caps, excluded.
 * So NIM here is an OPTIONAL user-run endpoint (their Linux/container or
 * NVIDIA API), never required, never auto-downloaded, never claimed to
 * run natively on Windows. Built-in DSP makeup is always the fallback.
 */

export const NIM_STUDIO_VOICE_VRAM_GB = 3.7;
export const NIM_EXPLANATION =
  'Optional: NVIDIA Studio Voice NIM can enhance the dry clone vocal before makeup. ' +
  'It runs in a Linux container (Docker + NVIDIA Container Toolkit) that you run yourself, ' +
  'or via NVIDIA API with your key. It does not run natively on Windows and is never ' +
  'downloaded automatically. Without it, the built-in DSP makeup chain is used.';

export interface NimConfig {
  endpoint: string; // e.g. http://127.0.0.1:9000 or https://integrate.api.nvidia.com
  enabled: boolean;
}

export function normalizeNimEndpoint(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return trimmed;
  } catch {
    return null;
  }
}

export type NimDecision =
  | { use: true; reason: string }
  | { use: false; reason: string; fallback: 'dsp' };

/** Decide NIM vs built-in DSP. Any doubt falls back to DSP, never blocks. */
export function nimDecision(input: {
  config: NimConfig;
  healthy: boolean | null; // null = not checked yet
  vramGb: number;
  hasApiKey: boolean;
}): NimDecision {
  if (!input.config.enabled) {
    return { use: false, reason: 'NIM enhancement is off; using built-in DSP makeup.', fallback: 'dsp' };
  }
  const endpoint = normalizeNimEndpoint(input.config.endpoint);
  if (!endpoint) {
    return { use: false, reason: 'No valid NIM endpoint set; using built-in DSP makeup.', fallback: 'dsp' };
  }
  const isCloud = endpoint.includes('nvidia.com');
  if (isCloud && !input.hasApiKey) {
    return { use: false, reason: 'NVIDIA API endpoint needs your API key; using built-in DSP makeup.', fallback: 'dsp' };
  }
  if (!isCloud && input.vramGb > 0 && input.vramGb < NIM_STUDIO_VOICE_VRAM_GB) {
    return {
      use: false,
      reason: `Studio Voice NIM profile needs ~${NIM_STUDIO_VOICE_VRAM_GB} GB VRAM; this GPU has ${input.vramGb.toFixed(1)} GB. Using built-in DSP makeup.`,
      fallback: 'dsp',
    };
  }
  if (input.healthy === false) {
    return { use: false, reason: 'NIM endpoint unreachable; using built-in DSP makeup.', fallback: 'dsp' };
  }
  if (input.healthy === null) {
    return { use: false, reason: 'NIM health not checked yet; using built-in DSP makeup.', fallback: 'dsp' };
  }
  return { use: true, reason: 'Studio Voice NIM reachable; enhancing dry vocal before makeup (A/B vs DSP kept).' };
}

/** Health/enhance paths on a user-run NIM endpoint (configurable base). */
export function nimPaths(endpoint: string): { health: string; enhance: string } {
  const base = normalizeNimEndpoint(endpoint) ?? '';
  return { health: `${base}/v1/health`, enhance: `${base}/v1/audio/enhancements` };
}
