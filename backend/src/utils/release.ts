import { readFileSync } from 'fs';
import path from 'path';

/**
 * Which release is running, for `GET /api/health`.
 *
 * Every deploy script writes the deployed commit to `.release-commit` at the
 * app root, one level above `backend/` (prod: `<sha>`, staging:
 * `<sha> <branch>`). It is read once at boot: a deploy swaps the file in and
 * then restarts the service, so the value the process booted with is the one
 * it is actually running.
 */
export const RELEASE_FILE = path.resolve(__dirname, '../../../.release-commit');

/** The short commit from the file's contents, or null when it is not one. */
export function parseRelease(contents: string): string | null {
  const sha = contents.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  return /^[0-9a-f]{7,40}$/.test(sha) ? sha.slice(0, 7) : null;
}

/** Never throws: a missing or unreadable file means "no release to report". */
export function readRelease(file: string = RELEASE_FILE): string | null {
  try {
    return parseRelease(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
