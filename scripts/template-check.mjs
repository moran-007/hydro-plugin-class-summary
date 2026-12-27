import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templateDir = path.join(root, 'templates');
const required = [
  'class_summary_attendance.html',
  'class_summary_curriculum.html',
  'class_summary_statistics.html',
  'class_summary_statistics_classes.html',
  'class_summary_sessions.html',
  'class_summary_create.html',
  'class_summary_session_detail.html',
  'class_summary_student_detail.html',
  'class_summary_profiles.html',
  'class_summary_profile_edit.html',
  'class_summary_ai_settings.html',
  'class_summary_batch.html',
  'class_summary_batches.html',
  'class_summary_periodic.html',
  'class_summary_message.html',
  'class_summary_styles.html',
  'class_summary_external.html',
  'class_summary_external_import.html',
  'class_summary_feedback.html',
  'class_summary_syllabus.html',
  'class_summary_knowledge_marks.html',
  'class_summary_ai_control.html',
  'class_summary_ai_dashboard.html',
  'class_summary_ai_endpoint.html',
  'class_summary_page_settings.html',
];
const files = await readdir(templateDir);
const charts = await readFile(path.join(templateDir, 'class_summary_statistics_charts.html'), 'utf8');
if (!charts.includes('data-period="{{ day.periodKey }}"') || !charts.includes('data-period="{{ point.periodKey }}"')) throw new Error('Statistics heat cells and curve points must share period keys');
for (const name of required) {
  if (!files.includes(name)) throw new Error(`Missing template: ${name}`);
  const content = await readFile(path.join(templateDir, name), 'utf8');
  if (!content.trim()) throw new Error(`Empty template: ${name}`);
  if (!['class_summary_styles.html', 'class_summary_knowledge_marks.html', 'class_summary_ai_endpoint.html', 'class_summary_page_settings.html'].includes(name) && !content.startsWith('{% extends "layout/basic.html" %}')) {
    throw new Error(`Template ${name} must extend Hydro's layout/basic.html`);
  }
  if (/\bform\./.test(content)) {
    throw new Error(`Template ${name} must not use form.* because Hydro's base layout shadows form with its form macro module`);
  }
  if (content.includes('settings.apiKey') || /name="apiKey"[^>]+value="[^"{]/.test(content)) {
    throw new Error(`API key could be rendered by ${name}`);
  }
}
const create = await readFile(path.join(templateDir, 'class_summary_create.html'), 'utf8');
for (const field of ['startAt', 'endAt', 'selectedUids', 'source_problem', 'source_homework', 'source_exam', 'source_training']) {
  if (!create.includes(`name="${field}"`)) throw new Error(`Session form is missing ${field}`);
}
for (const section of ['1. 选择总结范围', '2. 时间与教师', '3. 数据来源', '更多选项（一般无需修改）']) {
  if (!create.includes(section)) throw new Error(`Session form is missing reorganized section: ${section}`);
}
if (!create.includes('c.closest(\'label\').hidden=!allowed')) throw new Error('Session form must hide irrelevant source choices when switching summary kind');
if (!create.includes('classroomFields.title') || !create.includes('分析总结数据')) throw new Error('Session form must restore classroom fields and use generic summary wording');
const aiSettings = await readFile(path.join(templateDir, 'class_summary_ai_dashboard.html'), 'utf8');
if (!aiSettings.includes('name="generationCooldownMinutes"')) {
  throw new Error('AI settings form is missing generationCooldownMinutes');
}
for (const sampleSetting of ['minCodeSamples', 'maxCodeSamples', 'fullCodeSamples', 'codeSampleSelection']) {
  if (!aiSettings.includes(`name="${sampleSetting}"`)) throw new Error(`AI settings form is missing ${sampleSetting}`);
}
for (const priceControl of ['name="aiAction" value="modelPrice"', '从此刻之后按照当前定价', '核对之前所有']) {
  if (!aiSettings.includes(priceControl)) throw new Error(`AI settings form is missing unified pricing control: ${priceControl}`);
}
if (!aiSettings.includes('最近 30 次') || !aiSettings.includes('定价核对记录')) {
  throw new Error('AI settings form is missing the scoped pricing revision history');
}
const detail = await readFile(path.join(templateDir, 'class_summary_session_detail.html'), 'utf8');
if (!detail.includes('form="class-summary-generate"')) {
  throw new Error('Batch inputs must target the non-nested generation form');
}
if (detail.includes('<details class="cs-observation"')) throw new Error('Teacher observation rows must always be visible');
if (detail.includes('codeHabitTags') || detail.includes('cs-habit-picker')) throw new Error('The removed code-habit picker must not be rendered');
if (!detail.includes('cs-observation-inline')) {
  throw new Error('Teacher observation editor must use the compact horizontal layout');
}
for (const compactSelect of ['focus', 'independence', 'debugging', 'participation']) {
  if (!detail.includes(`name="observation_{{ item.uid }}_${compactSelect}"`)) throw new Error(`Teacher observation ${compactSelect} must be submitted with its student row`);
}
if (!detail.includes('class="cs-observation-note"')) throw new Error('Teacher observation note must stay compact and inline');
if (!detail.includes('name="observation_{{ item.uid }}_note"')) throw new Error('Teacher observation note must be submitted with its student row');
if (!detail.includes('name="singleUid"')) throw new Error('Each student row must provide a single-generation submit button');
if (!detail.includes('批量 AI 生成')) throw new Error('The toolbar must provide batch AI generation');
if (!detail.includes('批量本地生成') || !detail.includes('generateLocalUrl')) throw new Error('The toolbar must provide an explicit no-AI local generation path');
if (!detail.includes('name="syllabusIds"')) throw new Error('A classroom must support multiple syllabus references');
const studentDetail = await readFile(path.join(templateDir, 'class_summary_student_detail.html'), 'utf8');
for (const evidenceLabel of ['代码依据', '知识点依据', '证据提示']) {
  if (!studentDetail.includes(evidenceLabel)) throw new Error(`Student report must display ${evidenceLabel}`);
}
if (studentDetail.includes('>#{{ item.pid }}<') || studentDetail.includes('源码 #{{ evidence.pid }}')) throw new Error('Student summaries must show problem titles rather than numeric IDs');
if (!studentDetail.includes('report.displayPointSegments')) throw new Error('Legacy reports must use numbered, linked problem-title segments');
if (!studentDetail.includes('evidence.problemUrl') || !studentDetail.includes('查看提交源码')) throw new Error('Code evidence must link both the problem title and external submission source');
const feedback = await readFile(path.join(templateDir, 'class_summary_feedback.html'), 'utf8');
const cardExporter = await readFile(path.join(templateDir, 'class_summary_card_export.html'), 'utf8');
if (!feedback.includes('name="teacherDisplayName"')) throw new Error('Feedback cards must allow a per-card teacher name');
if (!feedback.includes('name="recommendedPids"') || !feedback.includes('href="{{ problem.url }}"')) throw new Error('Reinforcement recommendations must be selectable and link to actual problems');
const teachingHandler = await readFile(path.join(root, 'src', 'teaching-http.ts'), 'utf8');
if (!teachingHandler.includes("CARD_SECTIONS.map(section => section.id)")) throw new Error('Feedback cards must enable every available content section by default');
for (const exportId of ['cs-export-png', 'cs-export-pdf']) if (!feedback.includes(`id="${exportId}"`)) throw new Error(`Feedback card is missing ${exportId}`);
if (!feedback.includes('题目名称可点击打开原题')) throw new Error('Feedback card must describe linked problem names');
if (!feedback.includes('data-pdf-title="{{ cardTitle }}"') || !cardExporter.includes("pdfTitle + '信息报告'")) throw new Error('Feedback PDF filename must derive from the configured title');
if (!feedback.includes('{% include "class_summary_card_export.html" %}')) throw new Error('Feedback must use the shared local exporter');
if (!cardExporter.includes("new Blob(chunks,{type:'application/pdf'})") || !cardExporter.includes('/Subtype /Link')) throw new Error('Feedback PDF must be generated as a direct download with clickable links');
if (cardExporter.includes('window.print') || cardExporter.includes('contentWindow.print')) throw new Error('Feedback PDF must not open the browser print dialog');
const periodic = await readFile(path.join(templateDir, 'class_summary_periodic.html'), 'utf8');
if (!periodic.includes('displayParagraphs') || !periodic.includes('segment.href')) throw new Error('Periodic summaries must render linked problem-title segments');
const batch = await readFile(path.join(templateDir, 'class_summary_batch.html'), 'utf8');
const external = await readFile(path.join(templateDir, 'class_summary_external.html'), 'utf8');
if (external.includes('name="operation"')) throw new Error('Hydro reserves operation for postXxx dispatch; external forms must use externalAction');
for (const action of ['save', 'test', 'forget', 'discover']) {
  if (!external.includes(`name="externalAction" value="${action}"`)) throw new Error(`Missing external action: ${action}`);
}
const externalImport = await readFile(path.join(templateDir, 'class_summary_external_import.html'), 'utf8');
if (!externalImport.includes('name="externalAction" value="collectSelected"') || !externalImport.includes('name="selectedUids"')) {
  throw new Error('External student discovery result must provide the second-stage learner picker');
}
const externalHandler = await readFile(path.join(root, 'src', 'external-http.ts'), 'utf8');
if (!externalHandler.includes("arg(this, 'externalAction')")) throw new Error('External POST handler must use the same plugin-owned action field');
if (/name="externalPassword"[^>]*value=/.test(external)) throw new Error('External passwords must never be rendered');
for (const field of ['baseUrl', 'username', 'externalPassword', 'mode', 'hours', 'startAt', 'endAt', 'maxRecords', 'maxPages', 'anonymizeStudents', 'syllabusIds']) {
  if (!external.includes(`name="${field}"`)) throw new Error(`External configuration missing ${field}`);
}
if (external.includes('name="maxStudents"') || external.includes('name="uids"')) throw new Error('External discovery must select verified names instead of accepting a learner cap or manual UID list');
if (!external.includes('name="identityModeConfigured" value="1"')) throw new Error('External form must mark the new identity controls so stale forms remain anonymous');
if (!externalHandler.includes("bool(arg(this, 'identityModeConfigured'))")) throw new Error('External handler must keep stale pre-upgrade forms anonymous');
if (!externalHandler.includes('TeachingModel.getMany(domainId,syllabusIds)')) throw new Error('External import must validate every selected local or shared syllabus');
if (!externalHandler.includes('TeachingModel.list(domainId)')) throw new Error('External import page must list syllabuses from the current local domain');
if (!detail.includes('session.externalSource.anonymized')) throw new Error('External classroom label must distinguish anonymous and name-preserving imports');
if (!detail.includes('name="externalAiConsent"')) throw new Error('External AI generation must require explicit consent');
if (batch.includes('http-equiv="refresh"')) throw new Error('Batch page must not use full-page meta refresh');
if (!batch.includes('id="class-summary-batch-state"')) throw new Error('Batch page must expose a partial-refresh state region');
const profileEditor = await readFile(path.join(templateDir, 'class_summary_profile_edit.html'), 'utf8');
for (const chineseLabel of ['写作风格', '报告结构', '建议最多字数（软性）']) {
  if (!profileEditor.includes(chineseLabel)) throw new Error(`Template editor is missing Chinese label: ${chineseLabel}`);
}
console.log(`Template checks passed (${required.length} files).`);
