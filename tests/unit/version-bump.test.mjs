import { describe, expect, it } from 'vitest';
import { bumpChangelog, bumpFiles, bumpJsonVersion } from '../../scripts/version-bump.mjs';

describe('version-bump', () => {
  it('updates the version fields of package.json and package-lock.json', () => {
    expect(JSON.parse(bumpJsonVersion('{"version":"2026.12.3"}', '2026.12.4')).version).toBe('2026.12.4');
    const lock = JSON.parse(bumpJsonVersion(JSON.stringify({ version: '2026.12.3', packages: { '': { version: '2026.12.3' } } }), '2026.12.4'));
    expect(lock.version).toBe('2026.12.4');
    expect(lock.packages[''].version).toBe('2026.12.4');
  });

  it('moves the unreleased changelog entries under the new version heading', () => {
    const before = '# 更新日志\n\n## [未发布]\n\n### 修复\n\n- 一件事。\n\n## [2026.12.3] - 2026-12-03\n';
    const after = bumpChangelog(before, '2026.12.4', '2026-12-10');
    expect(after).toContain('## [未发布]\n\n## [2026.12.4] - 2026-12-10\n\n### 修复');
    expect(after).toContain('## [2026.12.3] - 2026-12-03');
  });

  it('fails loudly when the changelog has no unreleased section', () => {
    expect(() => bumpChangelog('# 更新日志\n\n## [2026.12.3] - 2026-12-03\n', '2026.12.4', '2026-12-10')).toThrow(/未发布/);
  });

  it('reports no change and writes nothing when the version already matches', () => {
    const files = {
      'package.json': '{"version":"2026.12.4"}',
      'package-lock.json': '{"version":"2026.12.4","packages":{"":{"version":"2026.12.4"}}}',
      'CHANGELOG.md': '## [未发布]\n',
    };
    const { changed } = bumpFiles('.', '2026.12.4', '2026-12-10', (file) => files[file], () => {
      throw new Error('must not write');
    });
    expect(changed).toEqual([]);
  });
});
