import { CurriculumModel } from './curriculum';
import { TeachingModel } from './teaching-model';
import { generationSyllabusIds, sessionSyllabusIds } from './knowledge';
import type { TeachingSession } from './types';

export async function sessionGenerationReference(session: TeachingSession) {
  const course = !session.externalSource && session.classroomId ? await CurriculumModel.settings(session.domainId, session.classroomId) : null;
  const ids = generationSyllabusIds(session, course?.syllabusIds || []);
  return { ids, syllabuses: await TeachingModel.getMany(session.domainId, ids),
    inherited: !session.syllabusSelectionConfigured && !sessionSyllabusIds(session).length && ids.length > 0,
    profileId: session.generationProfileId || course?.generationProfileId || '' };
}

export async function validatedSyllabusIds(domainId: string, values: unknown) {
  const ids = [...new Set((Array.isArray(values) ? values : values ? [values] : []).map(String).filter(Boolean))];
  if (ids.length > 20 || (await TeachingModel.getMany(domainId, ids)).length !== ids.length) throw new Error('选择中包含当前域不可用的大纲，最多选择 20 组');
  return ids;
}
