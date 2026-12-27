import { createHash } from 'node:crypto';
import { db } from 'hydrooj';
import type { ReportJob, TeachingSession } from './types';
import { preservePublishedCurriculum } from './curriculum';

export const attendancePublicationId = (domainId: string, sessionId: string, uid: number) =>
  createHash('sha256').update(JSON.stringify([domainId, sessionId, uid])).digest('hex');

// Generation and publication contend on the same document. Once a new job is staged,
// expiry and old browser forms can no longer publish the preceding version.
export async function holdAttendancePublication(session: TeachingSession, job: ReportJob) {
  if (!session.attendance || session.externalSource) return;
  await preservePublishedCurriculum(session, job.uid);
  try {
    await db.collection('class_summary.publication').updateOne({
      _id: attendancePublicationId(job.domainId, job.sessionId, job.uid),
      $or: [{ revisionAt: { $lt: job.createdAt } }, { revisionAt: { $exists: false } },
        { revisionAt: job.createdAt, sourceJobId: { $lt: job._id } }],
    }, { $set: { domainId: job.domainId, sessionId: job.sessionId, uid: job.uid, teacherUid: session.teacherUid,
      teacherUids: session.attendance.teacherUids, title: session.title, sourceJobId: job._id,
      revisionAt: job.createdAt, status: 'generating', updatedAt: new Date() },
    $unset: { report: '', deadlineAt: '', publishedAt: '', publishedBy: '', messagesQueued: '' } }, { upsert: true });
  } catch (error: any) { if (error?.code !== 11000) throw error; }
}
