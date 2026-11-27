import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { parseRelease, readRelease, RELEASE_FILE } from '../release';

describe('KAN-4 parseRelease', () => {
  const sha = '9f05b0f1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7';

  it('shortens the full commit prod writes', () => {
    expect(parseRelease(`${sha}\n`)).toBe('9f05b0f');
  });
  it('ignores the branch staging writes after the commit', () => {
    expect(parseRelease(`${sha} kan-4-health-release\n`)).toBe('9f05b0f');
  });
  it('accepts an already short commit', () => {
    expect(parseRelease('9F05B0F')).toBe('9f05b0f');
  });
  it('reports nothing for an empty or garbled file', () => {
    expect(parseRelease('')).toBeNull();
    expect(parseRelease('   \n')).toBeNull();
    expect(parseRelease('not-a-commit main')).toBeNull();
    expect(parseRelease('abc12')).toBeNull();
  });
});

describe('KAN-4 readRelease', () => {
  it('reads the commit from the file', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'release-')), '.release-commit');
    writeFileSync(file, '9f05b0f1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7 main\n');
    expect(readRelease(file)).toBe('9f05b0f');
  });
  it('returns null instead of throwing when the file is missing', () => {
    expect(readRelease('/nonexistent/.release-commit')).toBeNull();
  });
  it('looks at the app root, beside backend/', () => {
    // src/utils and dist/utils are both two levels under backend/.
    expect(RELEASE_FILE).toBe(path.resolve(__dirname, '../../../../.release-commit'));
  });
});
