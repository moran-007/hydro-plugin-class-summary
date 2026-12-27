import { describe, expect, it } from 'vitest';
import { linkifyProblemTitles, resolveProblemUrl, safeProblemUrl } from '../src/problem-links';

describe('problem title links', () => {
  it('links every repeated problem-title occurrence and prefers the longest title', () => {
    const segments = linkifyProblemTitles('循环求和需要复盘；求和之后再做循环求和。', [
      { title: '求和', sourceUrl: '/p/1' },
      { title: '循环求和', sourceUrl: '/p/2' },
    ]);
    expect(segments.filter((item) => item.href === '/p/2')).toHaveLength(2);
    expect(segments.filter((item) => item.href === '/p/1')).toHaveLength(1);
    expect(segments.map((item) => item.text).join('')).toBe('循环求和需要复盘；求和之后再做循环求和。');
  });

  it('accepts local and http links but rejects executable and protocol-relative links', () => {
    expect(safeProblemUrl('/p/10')).toBe('/p/10');
    expect(safeProblemUrl('https://example.com/p/10')).toBe('https://example.com/p/10');
    expect(safeProblemUrl('javascript:alert(1)')).toBe('');
    expect(safeProblemUrl('//example.com/p/10')).toBe('');
  });

  it('gives stored historical evidence a safe current-domain problem link', () => {
    expect(resolveProblemUrl(undefined, '/p/90')).toBe('/p/90');
    expect(resolveProblemUrl('', 'https://example.com/d/course/p/90')).toBe('https://example.com/d/course/p/90');
    expect(resolveProblemUrl('javascript:alert(1)', '/p/90')).toBe('/p/90');
    expect(resolveProblemUrl('/p/91', '/p/90')).toBe('/p/91');
  });
});
