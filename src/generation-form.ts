import type { TeacherObservation } from './types';
import { parseKnowledgeMarks } from './knowledge';

const ALLOWED_OBSERVATIONS: Record<string, string[]> = {
  focus: ['excellent', 'normal', 'average', 'needs_reminder'],
  independence: ['strong', 'normal', 'some_hints', 'many_hints'],
  debugging: ['independent', 'some_hints', 'many_hints'],
  participation: ['active', 'normal', 'limited'],
};

function clean(value: unknown, maxLength: number) {
  return String(value || '').trim().slice(0, maxLength);
}

export function resolveGenerationTargets(singleUid: unknown, selectedUids: unknown[], allowedUids: number[]) {
  const allowed = new Set(allowedUids);
  const single = Number(singleUid);
  if (Number.isInteger(single) && allowed.has(single)) return [single];
  return [...new Set(selectedUids.map(Number).filter((uid) => Number.isInteger(uid) && allowed.has(uid)))];
}

export function parseTeacherObservation(getValue: (name: string) => unknown, prefix = ''): TeacherObservation {
  const observation: TeacherObservation = {
    note: clean(getValue(`${prefix}note`), 500),
    // These legacy fields are deliberately cleared: code habits now come from real source-code analysis.
    codeHabit: '',
    codeHabitTags: [],
  };
  const rawKnowledge = getValue(`${prefix}knowledge`);
  if (rawKnowledge !== undefined && rawKnowledge !== '') observation.knowledge = parseKnowledgeMarks(rawKnowledge);
  for (const [key, allowed] of Object.entries(ALLOWED_OBSERVATIONS)) {
    const value = clean(getValue(`${prefix}${key}`), 30);
    if (allowed.includes(value)) (observation as any)[key] = value;
  }
  return observation;
}

export function parseInlineTeacherObservation(uid: number, getValue: (name: string) => unknown) {
  return parseTeacherObservation(getValue, `observation_${uid}_`);
}
