import { ForbiddenError, Handler, NotFoundError, PERM, ValidationError } from 'hydrooj';
import moment from 'moment-timezone';
import { trustedDomainId } from './domain';
import { safePublicError } from './errors';
import { externalBaseUrl, ExternalHydroClient, ExternalPermissionError } from './external-source';
import type { ExternalRequest } from './external-source';
import { decryptExternalPassword, encryptExternalPassword, ExternalImportRunner, ExternalModel } from './external-service';
import { ClassSummaryModel } from './model';
import { normalizeCodeSampleSettings } from './code-sampling';
import { AiGovernance } from './ai-governance';
import { TeachingModel } from './teaching-model';
import { parseSessionTimeRange } from './time-range';
import type { PluginConfig } from './types';

const arg = (handler: Handler, name: string, fallback: any = '') => handler.args?.[name] ?? handler.request?.body?.[name] ?? handler.request?.query?.[name] ?? fallback;
const bool = (value: unknown) => [true, 'true', 'on', '1', 1].includes(value as any);
function number(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value || fallback);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw new Error(`数字范围必须为 ${min}～${max}`);
  return parsed;
}
function positiveIntList(value: unknown) {
  const rows = Array.isArray(value) ? value : [value];
  const result = rows.flatMap((item) => String(item || '').split(/[\s,，]+/)).filter(Boolean).map(Number);
  if (result.some((uid) => !Number.isSafeInteger(uid) || uid <= 1)) throw new Error('学员编号必须是大于 1 的整数');
  return [...new Set(result)];
}
const labels: Record<string, string> = { waiting: '等待中', processing: '读取中', completed: '已完成', failed: '失败' };
const syllabusLabel=(job:any)=>(job.syllabusTitles||[]).join('、')||job.syllabusTitle||'';

export function applyExternalHandlers(ctx: any, config: PluginConfig, runner: ExternalImportRunner) {
  const ensureEnabled = () => { if (!config.enableExternalTesting) throw new NotFoundError('外部数据测试已关闭；已有课堂可从上课总结列表查看'); };
  class ExternalSettingsHandler extends Handler {
    async get() {
      ensureEnabled();
      const domainId = trustedDomainId(this); const ownerUid = Number(this.user._id);
      const [settings, imports, effectiveAi, syllabuses] = await Promise.all([
        ExternalModel.getSettings(domainId, ownerUid), ExternalModel.listImports(domainId, ownerUid), AiGovernance.effective(domainId), TeachingModel.list(domainId),
      ]);
      this.response.template = 'class_summary_external.html';
      this.response.body = {
        domainId,
        fields: { baseUrl: settings?.baseUrl || '', username: settings?.username || '', hasPassword: Boolean(settings?.encryptedPassword) },
        sampleSettings: normalizeCodeSampleSettings(effectiveAi.settings || {}),
        settingsUrl: this.url('class_summary_external'), listUrl: this.url('class_summary_sessions'),
        aiUrl: this.url('class_summary_ai_settings'), saved: bool(arg(this, 'saved')), forgotten: bool(arg(this, 'forgotten')),
        syllabuses,
        imports: imports.map((job) => ({ id: job._id, state: labels[job.state], message: job.message,
          kindLabel: job.kind === 'discovery' ? '学员名单' : '提交与源码',
          identityLabel: job.query.anonymizeStudents === false ? '保留外站名称' : '匿名', syllabusTitle: syllabusLabel(job),
          recentEvidenceLabel: job.query.includeRecentEvidence ? '已允许不足时回溯' : '仅所选时段',
          createdAt: moment(job.createdAt).tz(config.timezone).format('YYYY-MM-DD HH:mm:ss'),
          url: this.url('class_summary_external_import', { id: job._id }) })),
      };
    }
    async post() {
      ensureEnabled();
      // Hydro reserves "operation" for postXxx dispatch. Use a plugin-owned field for this shared POST handler.
      const domainId = trustedDomainId(this); const ownerUid = Number(this.user._id); const op = String(arg(this, 'externalAction'));
      try {
        if (op === 'forget') {
          await ExternalModel.forgetSettings(domainId, ownerUid);
          this.response.redirect = `${this.url('class_summary_external')}?forgotten=1`; return;
        }
        const saved = await ExternalModel.getSettings(domainId, ownerUid);
        if (op === 'save') {
          const baseUrl = externalBaseUrl(arg(this, 'baseUrl')); const username = String(arg(this, 'username')).trim();
          if (!username || username.length > 100) throw new Error('请填写有效的外站用户名');
          const password = String(arg(this, 'externalPassword'));
          if (!password && (!saved?.encryptedPassword || baseUrl !== saved.baseUrl || username !== saved.username)) {
            throw new Error('首次配置或更换网址/账号时必须重新填写密码，避免将旧密码发送给其他网站');
          }
          await ExternalModel.saveSettings({ domainId, ownerUid, baseUrl, username,
            encryptedPassword: password ? encryptExternalPassword(password, config.credentialEncryptionSecret) : saved!.encryptedPassword,
            updatedAt: new Date() });
          this.response.redirect = `${this.url('class_summary_external')}?saved=1`; return;
        }
        if (!saved?.encryptedPassword) throw new Error('请先保存外站连接配置');
        if (op === 'collectSelected') {
          const discoveryId = String(arg(this, 'discoveryId')).trim();
          const discoveryJob = await ExternalModel.getImport(domainId, discoveryId);
          if (!discoveryJob || discoveryJob.ownerUid !== ownerUid || discoveryJob.kind !== 'discovery'
            || discoveryJob.state !== 'completed' || !discoveryJob.discovery) throw new Error('学员名单不存在、尚未完成或不属于当前账号，请重新读取名单');
          if (saved.baseUrl !== discoveryJob.discovery.baseUrl) throw new Error('外站网址已更改，请重新读取学员名单');
          const uids = positiveIntList(arg(this, 'selectedUids', []));
          if (!uids.length) throw new Error('请至少选择一名学员');
          const allowed = new Set(discoveryJob.discovery.candidates.map((item) => item.uid));
          if (uids.some((uid) => !allowed.has(uid))) throw new Error('选择中包含未在该时段名单内的学员，请重新读取名单');
          const syllabusIds=[...new Set([...(discoveryJob.syllabusIds||[]),discoveryJob.syllabusId||''].filter(Boolean))];
          const syllabuses=await TeachingModel.getMany(domainId,syllabusIds);
          if (syllabuses.length!==syllabusIds.length) throw new Error('所选本站课程大纲已删除或不属于当前域，请重新读取名单');
          const query: ExternalRequest = { ...discoveryJob.query, mode: 'custom',
            startAt: new Date(discoveryJob.discovery.startAt), endAt: new Date(discoveryJob.discovery.endAt), uids };
          const aiSettings = (await AiGovernance.effective(domainId)).settings;
          const job = await ExternalModel.enqueue(domainId, ownerUid, {
            baseUrl: saved.baseUrl, username: saved.username, encryptedPassword: saved.encryptedPassword,
          }, query, normalizeCodeSampleSettings(aiSettings || {}), syllabuses, discoveryJob._id);
          runner.notify();
          this.response.redirect = this.url('class_summary_external_import', { id: job._id });
          return;
        }
        if (op === 'test') {
          const client = new ExternalHydroClient(saved.baseUrl);
          try {
            await client.login(saved.username, decryptExternalPassword(saved.encryptedPassword, config.credentialEncryptionSecret));
            const data = await client.list(1, true);
            if (!Array.isArray(data.rdocs) || data.all !== true) throw new Error('外站未提供全部活动记录');
            let record: any = null;
            let denied = 0;
            for (const candidate of data.rdocs.slice(0, 20)) {
              try {
                record = await client.record(String(candidate._id));
                break;
              } catch (error) {
                if (!(error instanceof ExternalPermissionError)) throw error;
                denied += 1;
              }
            }
            this.response.template = 'class_summary_message.html';
            this.response.body = { title: '外站连接测试成功',
              message: data.rdocs.length
                ? record
                  ? `可读取含作业/比赛的提交列表，并已找到${record?.rdoc?.code?.trim() ? '可读取源码' : '详情可读但源码为空'}的记录。${denied ? `另有 ${denied} 条抽查记录受外站源码权限限制，正式读取时会保留列表事实并自动尝试其他可读记录。` : ''}未调用 AI，未修改外站学习记录。`
                  : `登录及提交列表读取成功，但最近抽查的 ${Math.min(20, data.rdocs.length)} 条记录均受外站源码权限限制。正式读取仍会保留列表事实并标注缺少源码，不会绕过外站权限。未调用 AI。`
                : '登录及列表查询成功，但域内暂无记录。未调用 AI。', backUrl: this.url('class_summary_external') };
          } finally { client.close(); }
          return;
        }
        if (op !== 'discover') throw new Error('未知操作');
        const mode = String(arg(this, 'mode', 'latest'));
        if (!['latest', 'custom'].includes(mode)) throw new Error('请选择自动或手动时间范围');
        const identityModeConfigured = bool(arg(this, 'identityModeConfigured'));
        const query: ExternalRequest = {
          mode: mode as ExternalRequest['mode'], hours: number(arg(this, 'hours'), 2, 1, 24),
          maxRecords: number(arg(this, 'maxRecords'), 500, 20, 2000),
          maxPages: number(arg(this, 'maxPages'), 10, 1, 20), includeActivities: bool(arg(this, 'includeActivities')), uids: [],
          // A page left open before this option existed has no marker and must retain the old anonymous default.
          anonymizeStudents: !identityModeConfigured || bool(arg(this, 'anonymizeStudents')),
          includeRecentEvidence: bool(arg(this, 'includeRecentEvidence')),
        };
        if (mode === 'custom') Object.assign(query, parseSessionTimeRange(arg(this, 'startAt'), arg(this, 'endAt'), 24, config.timezone));
        const syllabusIds:string[]=[...new Set<string>((Array.isArray(arg(this,'syllabusIds',[]))?arg(this,'syllabusIds',[]):[arg(this,'syllabusIds','')]).map((value:unknown)=>String(value)).filter(Boolean))].slice(0,20);
        const syllabuses=await TeachingModel.getMany(domainId,syllabusIds);
        if (syllabuses.length!==syllabusIds.length) throw new Error('选择中包含当前域不可用的课程大纲');
        const aiSettings = (await AiGovernance.effective(domainId)).settings;
        const job = await ExternalModel.enqueueDiscovery(domainId, ownerUid, {
          baseUrl: saved.baseUrl, username: saved.username, encryptedPassword: saved.encryptedPassword,
        }, query, normalizeCodeSampleSettings(aiSettings || {}), syllabuses);
        runner.notify();
        this.response.redirect = this.url('class_summary_external_import', { id: job._id });
      } catch (error) { throw new ValidationError(safePublicError(error, '外站配置或采集失败')); }
    }
  }
  class ExternalImportHandler extends Handler {
    async get() {
      ensureEnabled();
      const job = await ExternalModel.getImport(trustedDomainId(this), String(arg(this, 'id')));
      if (!job) throw new NotFoundError('外部读取任务不存在');
      if (job.ownerUid !== Number(this.user._id)) throw new ForbiddenError('只能查看自己创建的外部读取任务');
      this.response.template = 'class_summary_external_import.html';
      this.response.body = { job: { id: job._id, state: labels[job.state], message: job.message,
        kindLabel: job.kind === 'discovery' ? '学员名单' : '提交与源码',
        identityLabel: job.query.anonymizeStudents === false ? '保留外站名称' : '匿名', syllabusTitle: syllabusLabel(job),
        recentEvidenceLabel: job.query.includeRecentEvidence ? '已允许不足时回溯' : '仅所选时段',
        recordCount: job.recordCount || 0, candidateCount: job.candidateCount || 0, studentCount: job.studentCount || 0 },
        discovery: job.kind === 'discovery' && job.state === 'completed' && job.discovery ? {
          id: job._id,
          rangeLabel: `${moment(job.discovery.startAt).tz(config.timezone).format('YYYY-MM-DD HH:mm')} ～ ${moment(job.discovery.endAt).tz(config.timezone).format('YYYY-MM-DD HH:mm')}`,
          recordCount: job.discovery.recordCount,
          candidates: job.discovery.candidates.map((item) => ({ ...item,
            lastSubmittedAt: moment(item.lastSubmittedAt).tz(config.timezone).format('YYYY-MM-DD HH:mm') })),
        } : null,
        settled: ['completed', 'failed'].includes(job.state), failed: job.state === 'failed',
        settingsUrl: this.url('class_summary_external'), sessionUrl: job.sessionId ? this.url('class_summary_session_detail', { id: job.sessionId }) : '' };
    }
  }
  ctx.Route('class_summary_external', '/class-summary/external', ExternalSettingsHandler, PERM.PERM_EDIT_DOMAIN);
  ctx.Route('class_summary_external_import', '/class-summary/external/import/:id', ExternalImportHandler, PERM.PERM_EDIT_DOMAIN);
}
