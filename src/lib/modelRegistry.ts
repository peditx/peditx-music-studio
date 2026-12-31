/**
 * Catalog id -> bundled engine downloader name mapping.
 *
 * The bundled ACE-Step downloader (`acestep.model_downloader --list`) only
 * knows these download names: "main" plus SUBMODEL_REGISTRY keys. The main
 * bundle (ACE-Step/Ace-Step1.5) contains four components that have NO
 * separate download name: acestep-v15-turbo, vae, Qwen3-Embedding-0.6B and
 * acestep-5Hz-lm-1.7B. Passing a component name to --model fails with
 * "Unknown model" (live Windows bug, 2026-12-31), so catalog entries for
 * main components must download via "main".
 *
 * Keep ENGINE_DOWNLOAD_NAMES in sync with model_downloader.py
 * (list_available_models). The pure-logic test fails if any catalog entry
 * resolves to a name absent from this snapshot. The Rust side mirrors this
 * table in `engine_download_name` / `checkpoint_dir_name` (lib.rs).
 */

/** Snapshot of `acestep.model_downloader --list` download names. */
export const ENGINE_DOWNLOAD_NAMES: readonly string[] = [
  'main',
  'acestep-5Hz-lm-0.6B',
  'acestep-5Hz-lm-4B',
  'acestep-v15-turbo-shift3',
  'acestep-v15-sft',
  'acestep-v15-base',
  'acestep-v15-turbo-shift1',
  'acestep-v15-turbo-continuous',
  'acestep-v15-xl-base',
  'acestep-v15-xl-sft',
  'acestep-v15-xl-turbo',
];

/** Catalog ids that ship inside the "main" bundle, with their on-disk
 * checkpoint directory names (note: VAE lives in `vae`, not the catalog id). */
export const MAIN_COMPONENTS: Record<string, string> = {
  'acestep-v15-turbo': 'acestep-v15-turbo',
  'acestep-5Hz-lm-1.7B': 'acestep-5Hz-lm-1.7B',
  'Qwen3-Embedding-0.6B': 'Qwen3-Embedding-0.6B',
  'acestep-v15-vae': 'vae',
};

export function isMainComponent(catalogId: string): boolean {
  return catalogId in MAIN_COMPONENTS;
}

/** Name to pass to `acestep.model_downloader --model`. */
export function engineDownloadName(catalogId: string): string {
  return isMainComponent(catalogId) ? 'main' : catalogId;
}

/** Directory under checkpoints/ where this catalog entry lands on disk. */
export function checkpointDirName(catalogId: string): string {
  return MAIN_COMPONENTS[catalogId] ?? catalogId;
}

/** Inverse of checkpointDirName for inventory scans (vae -> catalog id). */
export function catalogIdForCheckpointDir(dirName: string): string {
  for (const [id, dir] of Object.entries(MAIN_COMPONENTS)) {
    if (dir === dirName) return id;
  }
  return dirName;
}

/** Strip Windows extended-length prefix for display only. */
export function displayPath(path: string): string {
  if (path.startsWith('\\\\?\\UNC\\')) return `\\\\${path.slice(8)}`;
  if (path.startsWith('\\\\?\\')) return path.slice(4);
  return path;
}

/** Strip extended-length prefixes anywhere inside a log/error message. */
export function displayText(text: string): string {
  return text.replace(/\\\\\?\\UNC\\/g, '\\\\').replace(/\\\\\?\\/g, '');
}
