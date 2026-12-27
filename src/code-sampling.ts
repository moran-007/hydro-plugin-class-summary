import type { CodeSampleSelectionBasis, CodeSampleSettings, SourceCodeSample } from './types';

const BASES: CodeSampleSelectionBasis[] = ['balanced', 'recent', 'problem_coverage', 'diagnostic'];

function integer(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

export function normalizeCodeSampleSettings(value: Partial<CodeSampleSettings> = {}): CodeSampleSettings {
  const maxCodeSamples = integer(value.maxCodeSamples, 8, 1, 20);
  return {
    minCodeSamples: Math.min(integer(value.minCodeSamples, 3, 1, 20), maxCodeSamples),
    maxCodeSamples,
    fullCodeSamples: Math.min(integer(value.fullCodeSamples, 3, 1, 20), maxCodeSamples),
    codeSampleSelection: BASES.includes(value.codeSampleSelection as CodeSampleSelectionBasis)
      ? value.codeSampleSelection as CodeSampleSelectionBasis
      : 'balanced',
  };
}

function timeValue(sample: SourceCodeSample) {
  const value = new Date(sample.submittedAt || 0).getTime();
  return Number.isFinite(value) ? value : 0;
}

function sourceFingerprint(code: string) {
  // Only ignore transport/line-ending noise. Whitespace inside a string literal can change a program's
  // output, so an aggressive whitespace collapse would incorrectly discard meaningful submissions.
  return code.replace(/\r\n?/g, '\n').split('\n').map(line => line.replace(/[ \t]+$/g, '')).join('\n').trim();
}

function numbered(lines: string[], start: number) {
  return lines.map((line, index) => `${start + index}: ${line}`);
}

function boundedLines(lines: string[], limit = 90) {
  if (lines.length <= limit) return { lines, omitted: 0 };
  const head = Math.ceil(limit * 0.65), tail = limit - head;
  return {
    lines: [...lines.slice(0, head), `…（中间省略 ${lines.length - limit} 行）…`, ...lines.slice(-tail)],
    omitted: lines.length - limit,
  };
}

function changeExcerpt(base: SourceCodeSample, current: SourceCodeSample) {
  const before = sourceFingerprint(base.code).split('\n');
  const after = sourceFingerprint(current.code).split('\n');
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
  if (prefix === before.length && prefix === after.length) return null;
  const contextStart = Math.max(0, prefix - 2);
  const changedEnd = Math.max(prefix, after.length - suffix);
  const contextEnd = Math.min(after.length, changedEnd + 2);
  const selected = boundedLines(numbered(after.slice(contextStart, contextEnd), contextStart + 1));
  const omitted = Math.max(0, after.length - (contextEnd - contextStart)) + selected.omitted;
  return {
    code: [
      `// 与提交 ${base.rid} 对比，仅发送修改处及相邻上下文`,
      `// 原代码 ${before.length} 行，当前代码 ${after.length} 行`,
      ...selected.lines,
    ].join('\n'),
    omitted,
  };
}

function keyExcerpt(sample: SourceCodeSample) {
  const lines = sourceFingerprint(sample.code).split('\n');
  const selectedIndexes = new Set<number>();
  for (let i = 0; i < Math.min(lines.length, 24); i += 1) selectedIndexes.add(i);
  for (let i = Math.max(0, lines.length - 18); i < lines.length; i += 1) selectedIndexes.add(i);
  lines.forEach((line, index) => {
    if (/^\s*#\s*(?:include|define)|\b(?:if|else|for|while|switch|case|return|class|struct)\b|\[[^\]]*\]/.test(line)) selectedIndexes.add(index);
  });
  const indexes = [...selectedIndexes].sort((a, b) => a - b).slice(0, 90);
  const output: string[] = [`// 关键结构摘录；完整代码共 ${lines.length} 行`];
  let previous = -2;
  for (const index of indexes) {
    if (index > previous + 1) output.push('…');
    output.push(`${index + 1}: ${lines[index]}`);
    previous = index;
  }
  return { code: output.join('\n'), omitted: Math.max(0, lines.length - indexes.length) };
}

/**
 * Builds the source-code payload sent to the model. The selected evidence stored by the plugin remains
 * unchanged; only the AI request is compacted. Exact duplicate submissions have already been removed by
 * selectCodeSamples. The configured number of representative samples is kept in full, while later
 * versions use a line-level change excerpt when a full same-problem baseline exists.
 */
export function buildPromptCodeSamples(input: SourceCodeSample[], rawSettings: Partial<CodeSampleSettings>) {
  const settings = normalizeCodeSampleSettings(rawSettings);
  const seen=new Set<string>();
  const unique=input.filter(sample=>{const fingerprint=sourceFingerprint(sample.code);if(!fingerprint||seen.has(fingerprint))return false;seen.add(fingerprint);return true;});
  const fullIds = new Set(unique.slice(0, settings.fullCodeSamples).map(sample => sample.rid));
  const fullByProblem = new Map<number, SourceCodeSample>();
  for (const sample of unique) if (fullIds.has(sample.rid) && !fullByProblem.has(sample.pid)) fullByProblem.set(sample.pid, sample);
  return unique.map((sample) => {
    if (fullIds.has(sample.rid)) {
      fullByProblem.set(sample.pid, fullByProblem.get(sample.pid) || sample);
      return { ...sample, promptMode: 'full' as const };
    }
    const base = fullByProblem.get(sample.pid);
    const changed = base ? changeExcerpt(base, sample) : null;
    const excerpt = changed || keyExcerpt(sample);
    return {
      ...sample,
      code: excerpt.code,
      promptMode: changed ? 'changes' as const : 'excerpt' as const,
      comparedWithRid: changed ? base?.rid : undefined,
      omittedLineCount: excerpt.omitted || undefined,
      selectionReason: `${sample.selectionReason || '补充样本'}；AI 请求仅发送${changed ? '相对修改处' : '关键结构摘录'}`,
    };
  });
}

export function selectCodeSamples(
  input: SourceCodeSample[],
  rawSettings: Partial<CodeSampleSettings>,
  acceptedStatus: number,
): SourceCodeSample[] {
  const settings = normalizeCodeSampleSettings(rawSettings);
  const latestFirst = [...input]
    .filter((item) => String(item.code || '').trim())
    .sort((left, right) => timeValue(right) - timeValue(left));
  const fingerprints = new Set<string>();
  const candidates = latestFirst.filter((item) => {
    const fingerprint = sourceFingerprint(item.code);
    if (!fingerprint || fingerprints.has(fingerprint)) return false;
    fingerprints.add(fingerprint);
    return true;
  });
  const selected: SourceCodeSample[] = [];
  const selectedIds = new Set<string>();
  const add = (sample: SourceCodeSample | undefined, reason: string) => {
    if (!sample || selected.length >= settings.maxCodeSamples || selectedIds.has(sample.rid)) return;
    selectedIds.add(sample.rid);
    selected.push({ ...sample, selectionReason: reason });
  };
  const addAll = (items: SourceCodeSample[], reason: string) => items.forEach((item) => add(item, reason));
  const firstPerProblem = (items: SourceCodeSample[]) => {
    const seen = new Set<number>();
    return items.filter((item) => {
      if (seen.has(item.pid)) return false;
      seen.add(item.pid);
      return true;
    });
  };
  const newestPerProblem = firstPerProblem(candidates);
  const diagnostic = candidates.filter((item) => Number(item.status) !== acceptedStatus);

  if (settings.codeSampleSelection === 'recent') {
    addAll(candidates, '按提交时间选择的近期代码');
  } else if (settings.codeSampleSelection === 'problem_coverage') {
    addAll(newestPerProblem, '覆盖不同题目的最新代码');
    addAll(candidates, '补充近期代码');
  } else if (settings.codeSampleSelection === 'diagnostic') {
    addAll(diagnostic, '用于分析错误或未通过提交');
    addAll(newestPerProblem, '补充不同题目的最新代码');
    addAll(candidates, '补充近期代码');
  } else {
    add(candidates[0], '课堂内最新代码');
    add(diagnostic.find((item) => item.pid !== selected[0]?.pid) || diagnostic[0], '补充不同评测结果的代码');
    addAll(newestPerProblem, '覆盖不同题目的最新代码');
    addAll(diagnostic, '补充不同评测结果的代码');
    const earliestPerRepeatedProblem = firstPerProblem([...candidates].reverse())
      .filter((item) => candidates.some((candidate) => candidate.pid === item.pid && candidate.rid !== item.rid));
    addAll(earliestPerRepeatedProblem, '同题较早版本，用于对照代码变化');
    addAll(candidates, '按提交时间补足样本');
  }
  return selected;
}

// Historical code is an opt-in supplement, never a replacement for this class's evidence.
export function selectRecentCodeEvidence(
  current: SourceCodeSample[], candidates: SourceCodeSample[], rawSettings: Partial<CodeSampleSettings>,
  beforeAt: Date, acceptedStatus: number,
): SourceCodeSample[] {
  const settings = normalizeCodeSampleSettings(rawSettings);
  const missing = Math.min(settings.minCodeSamples - current.length, settings.maxCodeSamples - current.length);
  if (missing <= 0) return [];
  const before = new Date(beforeAt).getTime(), earliest = before - 30 * 86400000;
  const ids = new Set(current.map(sample => sample.rid));
  const fingerprints = new Set(current.map(sample => sourceFingerprint(sample.code)));
  const eligible = candidates.filter(sample => {
    const at = timeValue(sample), fingerprint = sourceFingerprint(sample.code);
    return at >= earliest && at < before && !ids.has(sample.rid) && fingerprint && !fingerprints.has(fingerprint);
  });
  let remainingChars = Math.max(0, 60000 - current.reduce((total, sample) => total + sample.code.length, 0));
  return selectCodeSamples(eligible, { ...settings, minCodeSamples: missing, maxCodeSamples: missing }, acceptedStatus)
    .flatMap(sample => {
      if (!remainingChars) return [];
      const code = sample.code.slice(0, Math.min(8000, remainingChars));
      remainingChars -= code.length;
      return [{ ...sample, code, truncated: sample.truncated || code.length < sample.code.length || undefined,
        evidenceScope: 'recent-history' as const,
        selectionReason: `近期历史佐证：${(sample.selectionReason || '按时间选取').replace(/课堂内/g, '近期')}` }];
    });
}
