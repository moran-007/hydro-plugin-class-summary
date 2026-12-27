import { Handler, PERM, ForbiddenError, NotFoundError, ValidationError } from 'hydrooj';
import moment from 'moment-timezone';
import { AttendanceWorkflow, lessonRange, reviewHours } from './attendance-workflow';
import { trustedDomainId } from './domain';
import type { PluginConfig } from './types';
import { CurriculumModel } from './curriculum';
import { ClassSummaryModel } from './model';
import { TeachingModel } from './teaching-model';
import { withKnowledgeStars } from './report-knowledge';

const arg = (h: Handler, name: string, fallback: any = '') => h.args?.[name] ?? h.request?.body?.[name] ?? h.request?.query?.[name] ?? fallback;
const admin = (h: Handler) => Boolean(h.user.hasPerm?.(PERM.PERM_EDIT_DOMAIN));
const labels: Record<string, string> = { generating: '正在生成', generation_failed: '生成失败 · 请重新生成', review: '待教师审核', needs_action: '本地总结 · 待教师处理', published: '已发布' };

export function applyAttendanceHandlers(ctx: any, config: PluginConfig, workflow: AttendanceWorkflow) {
  class AttendanceHandler extends Handler {
    async get() {
      const domainId = trustedDomainId(this), uid = Number(this.user._id);
      const checkinId = String(arg(this, 'checkinId'));
      const lesson = checkinId ? await AttendanceWorkflow.lesson(domainId, checkinId) : null;
      if (checkinId && (!lesson || !AttendanceWorkflow.canUseLesson(lesson, uid, admin(this)))) throw new ForbiddenError('无权使用此课堂签到');
      const [pref, rows, failedTasks] = await Promise.all([
        AttendanceWorkflow.preference(domainId, uid), AttendanceWorkflow.list(domainId, uid, admin(this)),
        AttendanceWorkflow.taskList(domainId, uid, admin(this)),
      ]);
      const targetId = String(arg(this, 'publicationId'));
      if (targetId) {
        const target = await AttendanceWorkflow.publication(domainId, targetId);
        if (!target) throw new NotFoundError('总结不存在');
        if (!admin(this) && !target.teacherUids.includes(uid)) throw new ForbiddenError('无权查看此总结');
        rows.splice(0, rows.length, target);
      }
      let lessonError = '';
      if (lesson) try { lessonRange(lesson); } catch (error) { lessonError = (error as Error).message; }
      const course=lesson?.classroomId?await CurriculumModel.settings(domainId,String(lesson.classroomId)):null;
      const [syllabuses,profiles]=await Promise.all([TeachingModel.list(domainId),ClassSummaryModel.listProfiles(domainId,uid)]);
      this.response.template = 'class_summary_attendance.html';
      this.response.body = { pref: pref || { enabled: false, reviewHours: 24 }, lesson, lessonError, failedTasks,
        syllabuses:syllabuses.map(s=>({...s,selected:course?.syllabusIds.includes(s._id)})),
        profiles:profiles.map(p=>({...p,selected:p.profileId===(course?.generationProfileId||'institution-parent-default')})),
        syllabusUrl:this.url('class_summary_syllabus'),
        curriculumUrl:lesson?.classroomId?this.url('class_summary_classroom_curriculum',{id:String(lesson.classroomId)}):'',
        settingsUrl: this.url('class_summary_attendance'), listUrl: this.url('class_summary_sessions'),
        rows: rows.map((item: any) => ({ ...item, statusText: labels[item.status],
          report:item.report?{...item.report,content:withKnowledgeStars(item.report)}:undefined,
          deadlineText: item.deadlineAt ? moment(item.deadlineAt).tz(config.timezone).format('YYYY-MM-DD HH:mm') : '',
          publishUrl: this.url('class_summary_attendance_publish', { id: item._id }),
          detailUrl: this.url('class_summary_student_detail', { id: item.sessionId, uid: item.uid }),
          sessionUrl: this.url('class_summary_session_detail', { id: item.sessionId }),
        })) };
    }
    async post() {
      const domainId = trustedDomainId(this), uid = Number(this.user._id);
      const action = String(arg(this, 'action'));
      let hours: number;
      try { hours = reviewHours(arg(this, 'reviewHours', 24)); } catch (error) { throw new ValidationError((error as Error).message); }
      if (action === 'settings') {
        await AttendanceWorkflow.savePreference(domainId, uid, ['on', 'true', '1'].includes(String(arg(this, 'enabled'))), hours);
        this.response.redirect = this.url('class_summary_attendance');
      } else if (action === 'generate') {
        const lesson = await AttendanceWorkflow.lesson(domainId, String(arg(this, 'checkinId')));
        if (!lesson || !AttendanceWorkflow.canUseLesson(lesson, uid, admin(this))) throw new ForbiddenError('无权使用此课堂签到');
        // An administrator invokes the lesson owner's workflow when acting on somebody else's lesson.
        const ownerUid = AttendanceWorkflow.canUseLesson(lesson, uid, false) ? uid : Number(lesson.createdBy);
        let session;
        const configured=String(arg(this,'syllabusSelectionConfigured'))==='1';
        const raw=arg(this,'syllabusIds',[]);
        const selected=Array.isArray(raw)?raw:[raw];
        const profileId=String(arg(this,'profileId'));
        if(profileId){const profile=await ClassSummaryModel.getProfile(domainId,profileId);if(!profile || profile.scope==='teacher' && profile.ownerUid!==ownerUid)throw new ValidationError('请选择本班教师可用的总结模板');}
        try { session = await workflow.request(domainId, String(lesson._id), ownerUid, hours, true,
          configured?{syllabusIds:selected.map(String).filter(Boolean),profileId}:undefined); }
        catch (error) { throw new ValidationError((error as Error).message); }
        this.response.redirect = session ? this.url('class_summary_session_detail', { id: session._id }) : this.url('class_summary_attendance');
      } else throw new ValidationError('操作无效');
    }
  }
  class PublishHandler extends Handler {
    async post() {
      const domainId = trustedDomainId(this), uid = Number(this.user._id), id = String(arg(this, 'id'));
      const item = await AttendanceWorkflow.publication(domainId, id);
      if (!item) throw new NotFoundError('总结不存在');
      if (!admin(this) && !item.teacherUids.includes(uid)) throw new ForbiddenError('只能审核自己负责的总结');
      try { await workflow.publish(domainId, id, String(arg(this, 'sourceJobId')), uid); }
      catch (error) { throw new ValidationError((error as Error).message); }
      this.response.redirect = this.url('class_summary_attendance');
    }
  }
  ctx.Route('class_summary_attendance', '/class-summary/attendance', AttendanceHandler, PERM.PERM_CREATE_HOMEWORK);
  ctx.Route('class_summary_attendance_publish', '/class-summary/attendance/:id/publish', PublishHandler, PERM.PERM_CREATE_HOMEWORK);
}
