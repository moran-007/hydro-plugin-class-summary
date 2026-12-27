export function canAccessTeacherResource(userId: number, isDomainAdmin: boolean, ownerUid: number, teacherUids: number[] = []): boolean {
  return isDomainAdmin || (Number.isInteger(userId) && userId > 1 && (userId === ownerUid || teacherUids.includes(userId)));
}
