import { PERM, Schema, definePlugin } from 'hydrooj';
import { DEFAULT_PLUGIN_CONFIG, normalizePluginConfig } from './config';
import { HydroClassSummaryApi } from './hydro-api';
import { applyHandlers } from './http';
import { applyExternalHandlers } from './external-http';
import { applyTeachingHandlers } from './teaching-http';
import { applyCurriculumHandlers } from './curriculum-http';
import { CurriculumModel } from './curriculum';
import { applyAiHandlers } from './ai-http';
import { TeachingModel } from './teaching-model';
import { AiGovernance } from './ai-governance';
import { ExternalImportRunner, ExternalModel } from './external-service';
import { ClassSummaryModel } from './model';
import { ReportGenerationService, ReportJobRunner } from './report-service';
import type { PluginConfig } from './types';
import { applyStatisticsHandlers } from './statistics-http';
import { StatisticsModel } from './statistics-model';
import { AttendanceWorkflow } from './attendance-workflow';
import { applyAttendanceHandlers } from './attendance-http';
import { applyProfileLearning } from './profile-learning';

export * from './ai-client';
export * from './analysis';
export * from './config';
export * from './code-sampling';
export * from './credentials';
export * from './domain';
export * from './errors';
export * from './generation-form';
export * from './hydro-api';
export * from './job-state';
export * from './model';
export * from './profile-rules';
export * from './rate-limit';
export * from './report';
export * from './report-service';
export * from './time-range';
export * from './types';
export * from './statistics';
export * from './statistics-model';

export default definePlugin<PluginConfig>({
  name: 'hydro-plugin-class-summary',
  schema: Schema.object({
    maxActivitySummaryDays:Schema.number().default(31).min(1).max(366).description('作业 / 比赛总结允许的最大天数；仍受单次提交记录上限限制，课堂模式保持原时长限制'),
    enableExternalTesting: Schema.boolean().default(DEFAULT_PLUGIN_CONFIG.enableExternalTesting)
      .description('开启外部数据测试：关闭后隐藏入口并拒绝外部配置、连接测试和采集请求；已导入课堂仍可查看。保存配置后生效'),
    timezone: Schema.string().default(DEFAULT_PLUGIN_CONFIG.timezone)
      .description('课堂日期时间解释与展示所使用的 IANA 时区'),
    maxSessionHours: Schema.number().default(DEFAULT_PLUGIN_CONFIG.maxSessionHours).min(1).max(72)
      .description('单次课堂查询允许的最大时长（小时）'),
    maxRecordsPerSession: Schema.number().default(DEFAULT_PLUGIN_CONFIG.maxRecordsPerSession).min(100)
      .description('单个课堂时段最多读取的提交记录数'),
    acceptedScoreThreshold: Schema.number().default(DEFAULT_PLUGIN_CONFIG.acceptedScoreThreshold).min(0).max(100)
      .description('按分数判断题目完成的阈值'),
    activeGapMinutes: Schema.number().default(DEFAULT_PLUGIN_CONFIG.activeGapMinutes).min(1).max(120)
      .description('估算活跃时间时，连续提交之间允许计入的最大间隔'),
    credentialEncryptionSecret: Schema.string().default(DEFAULT_PLUGIN_CONFIG.credentialEncryptionSecret)
      .description('API Key 加密主密钥，至少 24 字符；也可使用 CLASS_SUMMARY_ENCRYPTION_SECRET 环境变量'),
    allowInsecureAiEndpoint: Schema.boolean().default(DEFAULT_PLUGIN_CONFIG.allowInsecureAiEndpoint)
      .description('允许管理员配置 HTTP AI 接口，仅建议可信局域网使用'),
    aiRequestTimeoutMs: Schema.number().default(DEFAULT_PLUGIN_CONFIG.aiRequestTimeoutMs).min(5000).max(300000)
      .description('单次 AI 请求超时毫秒数'),
    maxAiOutputTokens: Schema.number().default(DEFAULT_PLUGIN_CONFIG.maxAiOutputTokens).min(0)
      .description('默认单次输出 Token 上限；0 关闭，不发送 max_tokens；正整数无插件最高值。可在 AI 配置的生成与证据中覆盖，模板字数仅作软建议'),
    siteAiConcurrency: Schema.number().default(DEFAULT_PLUGIN_CONFIG.siteAiConcurrency).min(1).max(20)
      .description('全站报告任务并发数'),
    teacherAiConcurrency: Schema.number().default(DEFAULT_PLUGIN_CONFIG.teacherAiConcurrency).min(1).max(10)
      .description('单教师报告任务并发数'),
  }).description('课堂时段提交聚合、事实分析与总结'),
  async apply(ctx, rawConfig) {
    const config = normalizePluginConfig(rawConfig);
    const generation = new ReportGenerationService(
      config,
      HydroClassSummaryApi.user.getList,
      HydroClassSummaryApi.record.codeSamples,
      HydroClassSummaryApi.problem.knowledgeEvidence,
      HydroClassSummaryApi.record.recentCodeSamples,
      StatisticsModel.getPortrait,
    );
    let attendanceWorkflow: AttendanceWorkflow;
    const runner = new ReportJobRunner(config, generation, (report, job) => attendanceWorkflow.onGenerated(report, job));
    attendanceWorkflow = new AttendanceWorkflow(config, runner);
    const externalRunner = new ExternalImportRunner(config);
    applyHandlers(ctx, config, runner);
    applyExternalHandlers(ctx, config, externalRunner);
    applyTeachingHandlers(ctx, config);
    applyCurriculumHandlers(ctx, config);
    applyAiHandlers(ctx, config);
    applyStatisticsHandlers(ctx, config);
    applyProfileLearning(ctx);
    applyAttendanceHandlers(ctx, config, attendanceWorkflow);
    ctx.injectUI?.('Nav', 'class_summary_sessions', { prefix: 'class-summary' }, undefined, PERM.PERM_CREATE_HOMEWORK);
    ctx.injectUI?.('UserDropdown', 'class_summary_statistics', { icon: 'chart' }, undefined, PERM.PERM_VIEW);
    ctx.injectUI?.('DomainManage', 'class_summary_ai_settings', { family: 'Teaching', icon: 'chart' }, undefined, PERM.PERM_EDIT_DOMAIN);
    ctx.i18n?.load?.('zh', {
      class_summary_sessions: '学习总结',
      class_summary_create: '新建学习总结',
      class_summary_session_detail: '课堂分析详情',
      class_summary_student_detail: '学员事实详情',
      class_summary_observation: '保存教师点评',
      class_summary_generate: '生成课堂总结',
      class_summary_batch: '批量生成任务',
      class_summary_batches: '总结生成任务队列',
      class_summary_periodic: '阶段总结',
      class_summary_statistics: '做题统计与画像',
      class_summary_attendance: '课后自动总结与审核',
      class_summary_statistics_classes: '班级名单与协作',
      class_summary_practice_portrait: '个人做题标签',
      class_summary_profiles: '总结模板',
      class_summary_profile_create: '新建总结模板',
      class_summary_profile_edit: '编辑总结模板',
      class_summary_ai_settings: '上课总结 AI 配置',
      class_summary_ai_control: '课堂总结 AI 管理',
      class_summary_ai_dashboard: '课堂总结 AI 管理',
      class_summary_ai_test: 'AI 连接测试',
      class_summary_external: '外部数据测试',
      class_summary_external_import: '外部数据读取进度',
      class_summary_feedback: '课堂学习反馈卡',
      class_summary_syllabus: '课程大纲与知识点库',
      class_summary_classroom_curriculum: '班级课程大纲与掌握情况',
      class_summary_knowledge_marks: '知识点评分',
      class_summary_session_knowledge: '课堂知识点',
      class_summary_site_ai: '全站 AI 分配与用量',
    });
    ctx.i18n?.load?.('en', {
      class_summary_sessions: 'Class Summary',
      class_summary_create: 'Create Class Analysis',
      class_summary_session_detail: 'Class Analysis Details',
      class_summary_student_detail: 'Student Fact Details',
      class_summary_observation: 'Save Teacher Review',
      class_summary_generate: 'Generate Class Summary',
      class_summary_batch: 'Batch Generation Task',
      class_summary_batches: 'Summary Task Queue',
      class_summary_periodic: 'Periodic Summary',
      class_summary_profiles: 'Summary Templates',
      class_summary_profile_create: 'Create Summary Template',
      class_summary_profile_edit: 'Edit Summary Template',
      class_summary_ai_settings: 'Class Summary AI Settings',
      class_summary_ai_test: 'AI Connection Test',
    });
    await ClassSummaryModel.ensureIndexes();
    await ExternalModel.ensureIndexes();
    await TeachingModel.ensureIndexes();
    await CurriculumModel.ensureIndexes();
    await AiGovernance.ensureIndexes();
    await StatisticsModel.ensureIndexes();
    await AttendanceWorkflow.ensureIndexes();
    if (process.env.NODE_APP_INSTANCE === undefined || process.env.NODE_APP_INSTANCE === '0') {
      runner.start(ctx);
      if (!process.env.HYDRO_CLI) attendanceWorkflow.start(ctx);
      await externalRunner.start(ctx);
    }
  },
});
