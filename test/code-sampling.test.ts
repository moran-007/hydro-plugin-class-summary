import { describe, expect, it } from 'vitest';
import { buildPromptCodeSamples, normalizeCodeSampleSettings, selectCodeSamples } from '../src/code-sampling';

const samples = [
  { rid: '01', pid: 100, lang: 'cc', status: 2, submittedAt: new Date('2026-09-01T13:35:00+08:00'), code: 'int main(){return 1;}' },
  { rid: '02', pid: 100, lang: 'cc', status: 1, submittedAt: new Date('2026-09-01T13:55:00+08:00'), code: 'int main(){return 0;}' },
  { rid: '03', pid: 200, lang: 'cc', status: 6, submittedAt: new Date('2026-09-01T14:10:00+08:00'), code: 'int main(){ syntax error }' },
  { rid: '04', pid: 300, lang: 'cc', status: 1, submittedAt: new Date('2026-09-01T14:20:00+08:00'), code: 'int main(){return 3;}' },
  { rid: '05', pid: 200, lang: 'cc', status: 1, submittedAt: new Date('2026-09-01T14:30:00+08:00'), code: 'int main(){return 2;}' },
];

describe('source-code sample selection', () => {
  it('normalizes configurable soft minimum, hard maximum and basis', () => {
    expect(normalizeCodeSampleSettings({ minCodeSamples: 4, maxCodeSamples: 2, codeSampleSelection: 'unknown' })).toEqual({
      minCodeSamples: 2,
      maxCodeSamples: 2,
      fullCodeSamples: 2,
      codeSampleSelection: 'balanced',
    });
    expect(normalizeCodeSampleSettings({})).toEqual({
      minCodeSamples: 3,
      maxCodeSamples: 8,
      fullCodeSamples: 3,
      codeSampleSelection: 'balanced',
    });
  });

  it('balances time, problem coverage, result diversity and source-code diversity', () => {
    const selected = selectCodeSamples(samples, {
      minCodeSamples: 3,
      maxCodeSamples: 4,
      codeSampleSelection: 'balanced',
    }, 1);
    expect(selected).toHaveLength(4);
    expect(new Set(selected.map((item) => item.pid)).size).toBeGreaterThanOrEqual(3);
    expect(selected.some((item) => item.status !== 1)).toBe(true);
    expect(selected.every((item) => item.selectionReason)).toBe(true);
    expect(selected.filter((item) => item.code === 'int main(){return 0;}')).toHaveLength(1);
  });

  it('does not block generation when available samples are below the soft minimum', () => {
    const selected = selectCodeSamples(samples.slice(0, 1), {
      minCodeSamples: 3,
      maxCodeSamples: 8,
      codeSampleSelection: 'balanced',
    }, 1);
    expect(selected).toHaveLength(1);
  });

  it('keeps the configured representative submissions complete and sends only changes or key excerpts afterwards', () => {
    const source = [
      { ...samples[0], code: '#include <iostream>\nint main(){\n  int n;\n  std::cin >> n;\n  return 0;\n}' },
      { ...samples[1], code: '#include <iostream>\nint main(){\n  int n;\n  std::cin >> n;\n  std::cout << n;\n  return 0;\n}' },
      { ...samples[2], code: '#include <iostream>\nint main(){ return 2; }' },
      { ...samples[3], pid: 100, code: '#include <iostream>\nint main(){\n  int n;\n  std::cin >> n;\n  std::cout << n + 1;\n  return 0;\n}' },
      { ...samples[4], pid: 400, code: Array.from({length:120},(_,i)=>`int value${i} = ${i};`).join('\n') },
    ];
    const prompt = buildPromptCodeSamples([...source,{...source[0],rid:'exact-duplicate'}], { maxCodeSamples: 8, fullCodeSamples: 3 });
    expect(prompt).toHaveLength(source.length);
    expect(prompt.slice(0,3).every(item=>item.promptMode==='full')).toBe(true);
    expect(prompt[3]).toMatchObject({promptMode:'changes',comparedWithRid:'01'});
    expect(prompt[3].code).toContain('仅发送修改处');
    expect(prompt[4].promptMode).toBe('excerpt');
    expect(prompt[4].code.length).toBeLessThan(source[4].code.length);
  });

  it('does not treat output-changing whitespace inside string literals as a duplicate', () => {
    const selected=selectCodeSamples([
      {...samples[0],rid:'a',code:'std::cout << "a b";'},
      {...samples[0],rid:'b',submittedAt:new Date('2026-09-01T14:00:00+08:00'),code:'std::cout << "a  b";'},
    ],{maxCodeSamples:8},1);
    expect(selected).toHaveLength(2);
  });
});
