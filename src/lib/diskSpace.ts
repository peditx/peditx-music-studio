/**
 * Free-disk-space parsing/formatting (pure logic, no I/O).
 *
 * The Rust probe reports free space for the drive holding the install
 * folder and, separately, the drive holding the checkpoints folder
 * (models download there, so that is the number download warnings use).
 * Everything here is defensive: an unknown, negative, NaN or absurdly
 * huge value becomes `null` / "Unknown" instead of a confident-looking
 * wrong number, and a relative path never guesses a drive (never C:).
 */

export interface DiskSpaceInfo {
  /** "E:" on Windows, "\\server\share" for UNC, mount point on POSIX, else null. */
  drive: string | null;
  /** Folder whose drive was measured. */
  path: string;
  /** Authoritative free bytes when the probe could measure them. */
  free_bytes: number | null;
  /** free_bytes in GiB (labelled GB, as before), or null when unknown. */
  free_gb: number | null;
}

export const BYTES_PER_GB = 1024 * 1024 * 1024;
/** Sanity cap: no consumer drive has >1 PiB free; above this is a parse bug. */
export const MAX_FREE_BYTES = 1024 * 1024 * 1024 * 1024 * 1024; // 1 PiB
export const MAX_FREE_GB = MAX_FREE_BYTES / BYTES_PER_GB;

/**
 * Strictly parse the probe's plain-integer byte output. Anything that is
 * not bare decimal digits (grouping commas, decimals, exponents, signs,
 * surrounding text) is rejected rather than partially parsed.
 */
export function parseFreeBytesOutput(text: unknown): number | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const bytes = Number(trimmed);
  if (!Number.isSafeInteger(bytes) || bytes > MAX_FREE_BYTES) return null;
  return bytes;
}

/** Bytes -> GiB, or null for anything unusable. 0 is a real (full) drive. */
export function bytesToGb(bytes: unknown): number | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return null;
  if (bytes < 0 || bytes > MAX_FREE_BYTES) return null;
  return bytes / BYTES_PER_GB;
}

/** Validate a GB figure coming from any payload before it is displayed. */
export function sanitizeFreeGb(gb: unknown): number | null {
  if (typeof gb !== 'number' || !Number.isFinite(gb)) return null;
  if (gb < 0 || gb > MAX_FREE_GB) return null;
  return gb;
}

/** One-decimal display: "123.4 GB", or "Unknown" — never 0/NaN/huge-wrong. */
export function formatFreeGb(gb: unknown): string {
  const clean = sanitizeFreeGb(gb);
  return clean == null ? 'Unknown' : `${clean.toFixed(1)} GB`;
}

/**
 * Drive label for a Windows path: "E:\AI" / "e:/AI" / "\\?\E:\AI" -> "E:",
 * "\\server\share\models" -> "\\server\share". Relative or drive-relative
 * ("E:models") paths return null: the drive is genuinely unknown and must
 * never default to C:. POSIX paths return null (probe sends the mount).
 */
export function driveLabelForPath(path: unknown): string | null {
  if (typeof path !== 'string' || !path) return null;
  let p = path.trim();
  if (!p) return null;
  // Extended-length / device prefixes: \\?\E:\..., \\.\E:\..., \\?\UNC\s\sh\...
  const extended = p.match(/^\\\\[?.]\\(UNC\\)?/i);
  if (extended) {
    p = extended[1] ? `\\\\${p.slice(extended[0].length)}` : p.slice(extended[0].length);
  }
  const letter = p.match(/^([A-Za-z]):([\\/]|$)/);
  if (letter) return `${letter[1].toUpperCase()}:`;
  const unc = p.match(/^\\\\([^\\/]+)[\\/]([^\\/]+)(?:[\\/]|$)/);
  if (unc) return `\\\\${unc[1]}\\${unc[2]}`;
  return null;
}

/** True only when both labels exist and match (case-insensitive). */
export function sameDrive(a: string | null, b: string | null): boolean {
  return a != null && b != null && a.toLowerCase() === b.toLowerCase();
}

/**
 * Normalize a probe payload entry. free_bytes (when valid) is authoritative
 * and free_gb is recomputed from it, so a unit bug in one field cannot
 * survive. `fallbackFreeGb` covers the legacy single disk_free_gb field.
 */
export function normalizeDiskSpace(
  raw: Partial<DiskSpaceInfo> | null | undefined,
  fallbackPath: string,
  fallbackFreeGb?: number | null
): DiskSpaceInfo {
  const path = raw?.path || fallbackPath || '';
  const freeBytes =
    typeof raw?.free_bytes === 'number' &&
    Number.isSafeInteger(raw.free_bytes) &&
    raw.free_bytes >= 0 &&
    raw.free_bytes <= MAX_FREE_BYTES
      ? raw.free_bytes
      : null;
  const freeGb =
    freeBytes != null
      ? bytesToGb(freeBytes)
      : (sanitizeFreeGb(raw?.free_gb) ?? sanitizeFreeGb(fallbackFreeGb));
  return {
    drive: raw?.drive || driveLabelForPath(path),
    path,
    free_bytes: freeBytes,
    free_gb: freeGb,
  };
}

/**
 * Re-attribute a measurement to a (possibly newly picked) folder: if the
 * folder is on a different drive than the one measured, the free figure
 * no longer applies and becomes unknown until the next probe — showing
 * the old drive's number under the new drive is exactly the bug this
 * module exists to prevent.
 */
export function diskSpaceForPath(info: DiskSpaceInfo, path: string | null): DiskSpaceInfo {
  if (!path) return info;
  const label = driveLabelForPath(path);
  if (!label || sameDrive(label, info.drive)) return { ...info, path };
  return { drive: label, path, free_bytes: null, free_gb: null };
}

/** "E: · 123.4 GB free" / "E: · free space unknown" / "123.4 GB free". */
export function formatDiskSpace(info: DiskSpaceInfo | null | undefined): string {
  if (!info) return 'Unknown';
  const amount =
    info.free_gb == null ? 'free space unknown' : `${formatFreeGb(info.free_gb)} free`;
  return info.drive ? `${info.drive} · ${amount}` : amount;
}

/**
 * Warning when a download needs more than the checkpoints drive has free.
 * Null when it fits or when free space is unknown (unknown must not block
 * or falsely reassure; the UI shows "Unknown" separately).
 */
export function requiredSpaceWarning(
  requiredGb: number,
  info: DiskSpaceInfo | null | undefined
): string | null {
  if (!Number.isFinite(requiredGb) || requiredGb <= 0) return null;
  const free = sanitizeFreeGb(info?.free_gb);
  if (free == null || requiredGb <= free) return null;
  const where = info?.drive ? ` on ${info.drive}` : '';
  return `Needs ${requiredGb.toFixed(1)} GB but only ${free.toFixed(1)} GB is free${where} (checkpoints drive). Free space or deselect models.`;
}
