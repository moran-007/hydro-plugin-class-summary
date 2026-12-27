import { describe, expect, it } from 'vitest';
import { parseInlineTeacherObservation, resolveGenerationTargets } from '../src/generation-form';

describe('inline generation form', () => {
  it('uses only the clicked student for single generation and selected rows for batch generation', () => {
    expect(resolveGenerationTargets('7', ['7', '8'], [7, 8, 9])).toEqual([7]);
    expect(resolveGenerationTargets('', ['7', '9', '100'], [7, 8, 9])).toEqual([7, 9]);
  });

  it('reads one student row, keeps an empty note empty, and clears legacy code-habit fields', () => {
    const values: Record<string, unknown> = {
      observation_7_focus: 'normal',
      observation_7_independence: 'some_hints',
      observation_7_debugging: 'independent',
      observation_7_participation: 'active',
      observation_7_note: '',
      observation_8_focus: 'needs_reminder',
    };
    expect(parseInlineTeacherObservation(7, (name) => values[name])).toEqual({
      focus: 'normal',
      independence: 'some_hints',
      debugging: 'independent',
      participation: 'active',
      note: '',
      codeHabit: '',
      codeHabitTags: [],
    });
  });
});
