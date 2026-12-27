export type ProfileScope = 'institution' | 'teacher';

export function resolveProfileScope(
  existingScope: ProfileScope | undefined,
  requestedScope: ProfileScope,
  canCreateInstitution: boolean,
): ProfileScope {
  if (existingScope && existingScope !== requestedScope) throw new Error('已创建模板的模板级别不能修改');
  if (requestedScope === 'institution' && !canCreateInstitution) throw new Error('仅域管理员可创建机构模板');
  return requestedScope;
}
