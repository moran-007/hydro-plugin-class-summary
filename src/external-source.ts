import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { buildStudentAnalyses } from './analysis';
import { normalizeCodeSampleSettings, selectCodeSamples, selectRecentCodeEvidence } from './code-sampling';
import type { AnalysisOptions, CodeSampleSettings, ContestContext, ProblemKnowledgeEvidence, SourceCodeSample, StudentAnalysis, TeachingSession } from './types';

export interface ExternalConnection { baseUrl: string; username: string; encryptedPassword: string }
export interface ExternalRequest {
  mode: 'latest' | 'custom'; hours: number; startAt?: Date; endAt?: Date;
  // Kept optional only for compatibility with jobs created before the two-stage picker existed.
  // Explicitly selected learners are never capped by this legacy value.
  maxStudents?: number; maxRecords: number; maxPages: number; includeActivities: boolean; uids: number[];
  anonymizeStudents?: boolean;
  includeRecentEvidence?: boolean;
}
export interface ExternalStudentCandidate {
  uid: number; name: string; submissionCount: number; problemCount: number;
  firstSubmittedAt: Date; lastSubmittedAt: Date;
}
export interface ExternalStudentDiscovery {
  baseUrl: string; domainId: string; startAt: Date; endAt: Date;
  recordCount: number; candidates: ExternalStudentCandidate[];
}
export interface ExternalSourceInfo {
  baseUrl: string; domainId: string; importId: string; importedAt: Date;
  // Missing means anonymous for snapshots created before this field existed.
  anonymized?: boolean;
  recentEvidenceIncluded?: boolean;
  students: { uid: number; originalUid: number; name: string }[];
  problems: ProblemKnowledgeEvidence[]; warnings: string[]; codeSampleSettings: CodeSampleSettings;
}
export interface ExternalCollected {
  startAt: Date; endAt: Date; analyses: StudentAnalysis[];
  source: Omit<ExternalSourceInfo, 'importId' | 'importedAt'>;
  samples: { uid: number; codes: SourceCodeSample[] }[]; recordCount: number; candidateCount: number;
}

export class ExternalPermissionError extends Error {
  constructor(message = '外站账号无权读取此类记录或源码，请检查权限与来源范围') {
    super(message);
    this.name = 'ExternalPermissionError';
  }
}

const ZERO_OBJECT_ID = '000000000000000000000000';

function externalContest(value: unknown) {
  const contest = value ? String(value) : '';
  return contest && contest !== ZERO_OBJECT_ID ? contest : undefined;
}

// An empty mapping is intentional: never fall back to a same-number local user for an external session.
export function externalSessionUsers(session: Pick<TeachingSession, 'externalSource'>, uids: number[]) {
  if (!session.externalSource) return null;
  return Object.fromEntries(session.externalSource.students.filter((student) => uids.includes(student.uid))
    .map((student) => [student.uid, { uname: student.name }]));
}

export function externalOriginalUidForDisplay(session: Pick<TeachingSession, 'externalSource'>, uid: number) {
  if (!session.externalSource || session.externalSource.anonymized !== false) return undefined;
  return session.externalSource.students.find((student) => student.uid === uid)?.originalUid;
}

export function externalBaseUrl(value: unknown) {
  let url: URL;
  const raw = String(value || '').trim();
  if (/[\\%]/.test(raw) || /\/\.\.?(?:\/|$)/.test(raw)) throw new Error('外站网址不能包含转义路径或相对目录');
  try { url = new URL(raw); } catch { throw new Error('请填写有效的外站 HTTPS 网址'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.port && url.port !== '443')) {
    throw new Error('外站必须使用 HTTPS 默认端口，网址中不能带密码、查询参数或锚点');
  }
  if (!/^\/d\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) throw new Error('请填写完整域地址，例如 https://网站/d/yufa/');
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/`;
  return url.toString();
}

export function isPublicExternalAddress(address: string) {
  const family = isIP(address);
  if (family === 4) {
    const [a, b] = address.split('.').map(Number);
    return a > 0 && a < 224 && ![10, 127].includes(a)
      && !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254)
      && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && [0, 168].includes(b))
      && !(a === 198 && [18, 19, 51].includes(b)) && !(a === 203 && b === 0);
  }
  // Only globally routable unicast IPv6, excluding documentation addresses and transition ranges.
  const lower = address.toLowerCase();
  return family === 6 && /^[23]/.test(lower) && !lower.startsWith('2001:db8:')
    && !lower.startsWith('2001:0:') && !lower.startsWith('2002:');
}

export function externalRecordTime(id: string) {
  if (!/^[a-f\d]{24}$/i.test(id)) throw new Error('外站返回了无效的记录 ID');
  return new Date(Number.parseInt(id.slice(0, 8), 16) * 1000);
}

export class ExternalHydroClient {
  readonly baseUrl: string;
  readonly domainId: string;
  private cookies = new Map<string, string>();
  private requests = 0;
  private closed = false;
  constructor(baseUrl: string) {
    this.baseUrl = externalBaseUrl(baseUrl);
    this.domainId = new URL(this.baseUrl).pathname.split('/')[2];
  }
  sourceUrl(path: string) { return new URL(path, this.baseUrl).toString(); }
  close() { this.closed = true; this.cookies.clear(); }

  private async send(path: string, method: 'GET' | 'POST' = 'GET', body = '', redirects = 0): Promise<any> {
    if (this.closed) throw new Error('外部读取已停止');
    if (++this.requests > 240) throw new Error('外站读取次数已达安全上限，请缩小范围');
    const url = new URL(path, this.baseUrl);
    const base = new URL(this.baseUrl);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw new Error('已阻止跳转到配置域之外的地址');
    if (method === 'POST' && url.pathname !== `${base.pathname}login`) throw new Error('外站只允许登录，禁止写入学习数据');
    const addresses = await lookup(url.hostname, { all: true });
    if (!addresses.length || addresses.some((item) => !isPublicExternalAddress(item.address))) {
      throw new Error('禁止连接内网、回环、保留或云元数据地址');
    }
    const pinned = addresses.find((item) => item.family === 4) || addresses[0];
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (this.closed) throw new Error('外部读取已停止');
    const response = await new Promise<{ status: number; headers: any; body: string }>((resolve, reject) => {
      const headers: Record<string, string | number> = {
        Accept: 'application/json', 'User-Agent': 'ClassSummary-ReadOnly/0.6.7',
        Origin: base.origin, Referer: this.sourceUrl('login'),
      };
      if (this.cookies.size) headers.Cookie = [...this.cookies].map(([key, value]) => `${key}=${value}`).join('; ');
      if (method === 'POST') {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        headers['Content-Length'] = Buffer.byteLength(body);
      }
      const req = request(url, {
        method, headers, agent: false,
        // Pin validated DNS results to the actual connection, preventing DNS rebinding.
        lookup: ((_hostname: string, options: any, callback: any) => options?.all
          ? callback(null, [pinned]) : callback(null, pinned.address, pinned.family)) as any,
      }, (res) => {
        const parts: Buffer[] = []; let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 8 * 1024 * 1024) { res.destroy(); req.destroy(new Error('外站响应过大，请缩小读取范围')); return; }
          parts.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(parts).toString('utf8') }));
      });
      const timeout = setTimeout(() => req.destroy(new Error('外站请求超时，请稍后重试')), 15000);
      req.on('close', () => clearTimeout(timeout));
      req.on('error', () => reject(new Error('外站连接失败或超时，请检查网址及网络后重试')));
      req.end(body);
    });
    for (const cookie of response.headers['set-cookie'] || []) {
      const pair = cookie.split(';', 1)[0]; const split = pair.indexOf('=');
      if (split > 0) this.cookies.set(pair.slice(0, split), pair.slice(split + 1));
    }
    if (response.status >= 300 && response.status < 400) {
      if (redirects >= 3 || !response.headers.location) throw new Error('外站重定向异常');
      const target = new URL(response.headers.location, url);
      if (method === 'GET' && target.pathname.endsWith('/login')) throw new Error('外站登录失效或未授权，请检查账号密码');
      return this.send(target.toString(), 'GET', '', redirects + 1);
    }
    if (response.status === 401) throw new Error('外站登录失效或未授权，请检查账号密码');
    if (response.status === 403) throw new ExternalPermissionError();
    if (response.status === 429) throw new Error('外站限流，已停止读取，请稍后重试');
    if (response.status < 200 || response.status >= 300) throw new Error(`外站请求失败（HTTP ${response.status}）`);
    let parsed: any;
    try { parsed = JSON.parse(response.body); } catch { throw new Error('外站未返回 Hydro JSON 数据，可能需要验证码或登录已过期'); }
    if (parsed?.error) throw new Error('外站拒绝请求，请检查登录信息、权限或是否需要二次验证');
    return parsed;
  }

  async login(username: string, password: string) {
    if (!username.trim() || !password) throw new Error('请先配置外站用户名和密码');
    await this.send('login');
    await this.send('login', 'POST', new URLSearchParams({ uname: username.trim(), password, rememberme: 'false', redirect: new URL(this.baseUrl).pathname }).toString());
  }
  list(page: number, all: boolean) { return this.send(`record?page=${page}${all ? '&all=true' : ''}`); }
  record(id: string) { externalRecordTime(id); return this.send(`record/${id}`); }
  problem(pid: number) {
    if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('无效外站题号');
    return this.send(`p/${pid}`);
  }
}

export interface ExternalReader {
  baseUrl: string; domainId: string; sourceUrl(path: string): string;
  list(page: number, all: boolean): Promise<any>; record(id: string): Promise<any>; problem(pid: number): Promise<any>;
}

function externalDisplayName(user: any, uid: number) {
  if (!user || Number(user._id) !== uid) return '';
  return String(user.uname || '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function externalRows(data: any, client: ExternalReader, all: boolean): any[] {
  if (!Array.isArray(data.rdocs)) throw new Error('外站提交列表格式不兼容');
  if (all && data.all !== true) throw new Error('外站未确认返回全部活动，已停止以避免统计遗漏');
  const rows = data.rdocs.map((row: any) => {
    if (row.domainId !== client.domainId || !Number.isSafeInteger(row.uid) || row.uid <= 1
      || !Number.isSafeInteger(row.pid) || row.pid < 1 || !Number.isFinite(row.status) || !Number.isFinite(row.score)) {
      throw new Error('外站记录所属域、用户、题目或评测字段不完整，不能作为事实总结');
    }
    return { _id: String(row._id), uid: row.uid, pid: row.pid, status: row.status, score: row.score,
      lang: String(row.lang || ''), contest: externalContest(row.contest),
      submittedAt: externalRecordTime(String(row._id)) };
  });
  for (let index = 1; index < rows.length; index++) {
    if (rows[index].submittedAt > rows[index - 1].submittedAt) throw new Error('外站列表不是按提交时间倒序，无法保证完整性');
  }
  return rows;
}

interface ExternalRangeScan {
  startAt: Date; endAt: Date; records: Map<string, any>; recentRecords: Map<string, any>;
  warnings: string[]; externalNames: Map<number, string>; recentComplete: boolean;
  previousOldest: number; lastPage: number; maxRecentRecords: number;
}

async function scanExternalRange(
  client: ExternalReader, query: ExternalRequest,
  progress: (message: string) => Promise<void>,
): Promise<ExternalRangeScan> {
  const records = new Map<string, any>(); const recentRecords = new Map<string, any>();
  const warnings: string[] = []; const externalNames = new Map<number, string>();
  const recentLookbackMs = 30 * 24 * 60 * 60 * 1000;
  const maxRecentRecords = Math.min(2000, Math.max(200, query.maxRecords));
  let startAt = query.startAt; let endAt = query.endAt; let rangeComplete = false;
  let recentComplete = !query.includeRecentEvidence; let previousOldest = Infinity; let lastPage = 0;
  for (let page = 1; page <= query.maxPages; page++) {
    await progress(`正在读取提交列表，第 ${page} 页（只读，不调用 AI）`);
    const data = await client.list(page, query.includeActivities);
    lastPage = page;
    const rows = externalRows(data, client, query.includeActivities);
    if (!rows.length) { rangeComplete = true; recentComplete = true; break; }
    for (const row of rows) {
      const user = data.udict && typeof data.udict === 'object' ? data.udict[String(row.uid)] : null;
      const name = externalDisplayName(user, row.uid);
      if (name && !externalNames.has(row.uid)) externalNames.set(row.uid, name);
    }
    if (!startAt || !endAt) {
      if (query.mode !== 'latest') throw new Error('请填写有效的起止时间');
      endAt = new Date(Math.ceil((rows[0].submittedAt.getTime() + 1) / 60000) * 60000);
      startAt = new Date(endAt.getTime() - query.hours * 3600000);
    }
    const oldest = rows.at(-1).submittedAt.getTime();
    if (page > 1 && oldest >= previousOldest) throw new Error('外站分页未向前推进，已停止重复读取');
    previousOldest = oldest;
    for (const row of rows) {
      if (row.submittedAt >= startAt && row.submittedAt <= endAt) records.set(row._id, row);
      else if (query.includeRecentEvidence && row.submittedAt < startAt
        && row.submittedAt.getTime() >= startAt.getTime() - recentLookbackMs && recentRecords.size < maxRecentRecords) recentRecords.set(row._id, row);
    }
    if (records.size > query.maxRecords) throw new Error(`该时段超过 ${query.maxRecords} 条记录，请缩小时间范围；未保存不完整数据`);
    if (oldest < startAt.getTime()) rangeComplete = true;
    if (query.includeRecentEvidence && oldest < startAt.getTime() - recentLookbackMs) recentComplete = true;
    if (recentRecords.size >= maxRecentRecords) {
      warnings.push(`近期历史记录池达到 ${maxRecentRecords} 条安全上限，只从已读取记录中选取佐证。`);
      recentComplete = true;
    }
    // Do not read extra history until the selected student's actual class code is insufficient.
    if (rangeComplete) break;
  }
  if (!rangeComplete) throw new Error(`已达到 ${query.maxPages} 页上限，尚未覆盖时间起点；请缩小或调整时段`);
  if (!startAt || !endAt || !records.size) throw new Error('所选范围没有可读取的提交记录');
  return { startAt, endAt, records, recentRecords, warnings, externalNames,
    recentComplete, previousOldest, lastPage, maxRecentRecords };
}

/** Read list metadata only. This function never requests record details, source code or problems. */
export async function discoverExternalStudents(
  client: ExternalReader, query: ExternalRequest,
  progress: (message: string) => Promise<void> = async () => {},
): Promise<ExternalStudentDiscovery> {
  const scan = await scanExternalRange(client, { ...query, includeRecentEvidence: false, uids: [] }, progress);
  const grouped = new Map<number, { submissionCount: number; problemIds: Set<number>; first: Date; last: Date }>();
  for (const row of scan.records.values()) {
    const current = grouped.get(row.uid) || { submissionCount: 0, problemIds: new Set<number>(), first: row.submittedAt, last: row.submittedAt };
    current.submissionCount += 1; current.problemIds.add(row.pid);
    if (row.submittedAt < current.first) current.first = row.submittedAt;
    if (row.submittedAt > current.last) current.last = row.submittedAt;
    grouped.set(row.uid, current);
  }
  const candidates = [...grouped].sort((a, b) => b[1].submissionCount - a[1].submissionCount || a[0] - b[0])
    .map(([uid, value]) => ({ uid, name: scan.externalNames.get(uid) || `外站 UID ${uid}`,
      submissionCount: value.submissionCount, problemCount: value.problemIds.size,
      firstSubmittedAt: value.first, lastSubmittedAt: value.last }));
  return { baseUrl: client.baseUrl, domainId: client.domainId, startAt: scan.startAt, endAt: scan.endAt,
    recordCount: scan.records.size, candidates };
}

export async function collectExternalData(
  client: ExternalReader, query: ExternalRequest, options: Pick<AnalysisOptions, 'acceptedStatus' | 'statusKinds' | 'activeGapMinutes'>,
  rawSamples: Partial<CodeSampleSettings>, progress: (message: string) => Promise<void> = async () => {},
): Promise<ExternalCollected> {
  const sampleSettings = normalizeCodeSampleSettings(rawSamples);
  const recentLookbackMs = 30 * 24 * 60 * 60 * 1000;
  const scan = await scanExternalRange(client, query, progress);
  const { records, recentRecords, warnings, externalNames, maxRecentRecords } = scan;
  const { startAt, endAt } = scan;
  let { recentComplete, previousOldest, lastPage } = scan;
  const counts = new Map<number, number>();
  for (const row of records.values()) counts.set(row.uid, (counts.get(row.uid) || 0) + 1);
  const candidates = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([uid]) => uid);
  if (query.uids.some((uid) => !counts.has(uid))) throw new Error('指定学员中有人在完整时段内没有记录，请检查外站 UID');
  // New two-stage imports always provide explicit UIDs. The fallback only supports old queued jobs.
  const chosen = query.uids.length ? [...new Set(query.uids)] : candidates.slice(0, query.maxStudents ?? candidates.length);
  const anonymized = query.anonymizeStudents !== false;
  const students = chosen.map((originalUid, index) => ({
    uid: index + 2,
    originalUid,
    name: anonymized ? `外部学员 ${String(index + 1).padStart(2, '0')}` : (externalNames.get(originalUid) || `外站 UID ${originalUid}`),
  }));
  if (!anonymized) {
    const missingNames = students.filter((student) => !externalNames.has(student.originalUid));
    if (missingNames.length) warnings.push(`${missingNames.length} 名学员的外站显示名称不可验证，已使用外站 UID 标识；不会查询或绑定本站同号用户。`);
  }
  const chosenSet = new Set(chosen);
  const selected = [...records.values()].filter((row) => chosenSet.has(row.uid));
  for (const [id, row] of recentRecords) if (!chosenSet.has(row.uid)) recentRecords.delete(id);
  const extendHistory = async () => {
    if (recentComplete || lastPage >= query.maxPages) return false;
    await progress(`本堂代码少于软目标，正在读取近期历史列表，第 ${lastPage + 1} 页`);
    const data = await client.list(++lastPage, query.includeActivities);
    const rows = externalRows(data, client, query.includeActivities);
    if (!rows.length) { recentComplete = true; return false; }
    const oldest = rows.at(-1).submittedAt.getTime();
    if (oldest >= previousOldest) throw new Error('外站历史分页未向前推进，已停止重复读取');
    previousOldest = oldest;
    for (const row of rows) if (chosenSet.has(row.uid) && row.submittedAt < startAt!
      && row.submittedAt.getTime() >= startAt!.getTime() - recentLookbackMs && recentRecords.size < maxRecentRecords) recentRecords.set(row._id, row);
    if (oldest < startAt!.getTime() - recentLookbackMs || recentRecords.size >= maxRecentRecords) recentComplete = true;
    return true;
  };
  const contests: Record<string, ContestContext> = {}; const details = new Map<string, any>();
  const detail = async (row: any) => {
    if (details.has(row._id)) return details.get(row._id);
    const data = await client.record(row._id); const actual = data.rdoc;
    if (!actual || actual.domainId !== client.domainId || String(actual._id) !== row._id
      || actual.uid !== row.uid || actual.pid !== row.pid || actual.status !== row.status || actual.score !== row.score
      || String(externalContest(actual.contest) || '') !== String(row.contest || '') || String(actual.lang || '') !== row.lang) {
      throw new Error('记录详情与列表归属或评测结果不一致，可能正在重判；请稍后重新读取');
    }
    details.set(row._id, data); return data;
  };
  for (const id of new Set(selected.map((row) => row.contest).filter(Boolean))) {
    await progress('正在核对作业、比赛等活动来源');
    const activityRows = selected.filter((item) => item.contest === id);
    let data: any; let permissionSkipped = 0;
    for (const row of activityRows) {
      try { data = await detail(row); break; } catch (error) {
        if (!(error instanceof ExternalPermissionError)) throw error;
        permissionSkipped += 1;
      }
    }
    if (!data) throw new Error('所选活动的记录详情均无权读取，无法验证活动来源；请调整外站权限或取消包含活动');
    if (permissionSkipped) warnings.push(`核对活动来源时跳过 ${permissionSkipped} 条无权读取详情的记录，并使用同活动其他可读记录完成验证。`);
    const context = data.tdoc;
    if (!context || String(context.docId || context._id) !== id || !context.rule) throw new Error('无法验证外站活动来源，已停止，未将其猜作普通题库');
    contests[id] = { id, title: String(context.title || '').slice(0, 200), rule: String(context.rule), pids: context.pids };
  }
  const samples: ExternalCollected['samples'] = [];
  for (const student of students) {
    const own = selected.filter((row) => row.uid === student.originalUid);
    // Plan a bounded reserve so a permission-limited custom-test record can be replaced by another readable submission.
    const planLimit = Math.min(20, Math.max(sampleSettings.maxCodeSamples + 4, sampleSettings.maxCodeSamples * 2));
    const plan = selectCodeSamples(own.map((row) => ({ rid: row._id, pid: row.pid, lang: row.lang,
      status: row.status, submittedAt: row.submittedAt, code: row._id })),
    { ...sampleSettings, minCodeSamples: 1, maxCodeSamples: planLimit }, options.acceptedStatus);
    const fetched: SourceCodeSample[] = []; let permissionSkipped = 0;
    for (const planned of plan) {
      if (fetched.length >= sampleSettings.maxCodeSamples) break;
      await progress(`正在核对 ${student.name} 的代码 ${fetched.length + 1} / ${plan.length}`);
      const row = own.find((item) => item._id === planned.rid)!; let data: any;
      try { data = await detail(row); } catch (error) {
        if (!(error instanceof ExternalPermissionError)) throw error;
        permissionSkipped += 1;
        continue;
      }
      const sourceCode = typeof data.rdoc.code === 'string' ? data.rdoc.code : '';
      if (!sourceCode.trim()) { warnings.push(`${student.name} 的记录 ${row._id} 无可读取源码，仅保留评测事实`); continue; }
      fetched.push({ ...planned, evidenceScope: 'session', code: sourceCode.slice(0, 16000), truncated: sourceCode.length > 16000,
        sourceUrl: client.sourceUrl(`record/${row._id}`) });
    }
    if (permissionSkipped) warnings.push(`${student.name} 有 ${permissionSkipped} 条候选记录受外站源码权限限制，已跳过并改取其他可读代码；提交次数和评测结果仍按列表事实统计。`);
    const codes = selectCodeSamples(fetched, sampleSettings, options.acceptedStatus);
    if (query.includeRecentEvidence && codes.length < sampleSettings.minCodeSamples) {
      const missing = Math.min(sampleSettings.minCodeSamples - codes.length, sampleSettings.maxCodeSamples - codes.length);
      const planLimit = Math.min(20, Math.max(missing, missing * 3));
      const historicalFetched: SourceCodeSample[] = [];
      const checked = new Set<string>();
      let supplemental: SourceCodeSample[] = [];
      while (supplemental.length < missing && checked.size < planLimit) {
        const historicalRows = [...recentRecords.values()].filter(row => row.uid === student.originalUid && !checked.has(row._id));
        const historyPlan = selectCodeSamples(historicalRows.map(row => ({ rid: row._id, pid: row.pid, lang: row.lang,
          status: row.status, submittedAt: row.submittedAt, code: row._id })),
        { ...sampleSettings, minCodeSamples: 1, maxCodeSamples: planLimit - checked.size }, options.acceptedStatus);
        if (!historyPlan.length) {
          if (!await extendHistory()) break;
          continue;
        }
        for (const planned of historyPlan) {
          await progress(`正在读取 ${student.name} 的近期历史代码佐证（已补充 ${supplemental.length} / ${missing} 份）`);
          checked.add(planned.rid);
          const row = historicalRows.find(item => item._id === planned.rid)!; let data: any;
          try { data = await detail(row); } catch (error) {
            if (!(error instanceof ExternalPermissionError)) throw error;
            warnings.push(`${student.name} 的一条近期历史记录受外站源码权限限制，已跳过；不会为凑足软目标绕过权限。`);
            continue;
          }
          const sourceCode = typeof data.rdoc.code === 'string' ? data.rdoc.code : '';
          if (!sourceCode.trim()) continue;
          historicalFetched.push({ ...planned, evidenceScope: 'recent-history', code: sourceCode.slice(0, 16000), truncated: sourceCode.length > 16000,
            sourceUrl: client.sourceUrl(`record/${row._id}`) });
          supplemental = selectRecentCodeEvidence(codes, historicalFetched, sampleSettings, startAt, options.acceptedStatus);
          if (supplemental.length >= missing) break;
        }
      }
      codes.push(...supplemental);
      if (supplemental.length) warnings.push(`经手动勾选，为 ${student.name} 补充 ${supplemental.length} 份课堂开始前 30 天内的近期代码，仅作代码习惯佐证，不计入本堂统计。`);
      if (supplemental.length < missing) warnings.push(`${student.name} 的近期回溯已达到可读取范围或安全上限，不会为凑足软目标无限回溯。`);
    }
    if (codes.length < sampleSettings.minCodeSamples) warnings.push(`${student.name} 可读取代码共 ${codes.length} 份，少于软目标；不会补猜代码习惯。`);
    samples.push({ uid: student.uid, codes });
  }
  const problems: ProblemKnowledgeEvidence[] = [];
  const historicalPids = samples.flatMap(student => student.codes.filter(code => code.evidenceScope === 'recent-history').map(code => code.pid));
  const pids = [...new Set([...selected.map((row) => row.pid), ...historicalPids])];
  if (pids.length > 100) throw new Error('采样涉及题目过多，请减少人数或缩小时间范围');
  for (const pid of pids) {
    await progress(`正在读取题目信息 ${problems.length + 1} / ${pids.length}`);
    const data = await client.problem(pid); const problem = data.pdoc;
    if (!problem || problem.domainId !== client.domainId || problem.docId !== pid) throw new Error('外站题目信息归属不一致');
    let statement = typeof problem.content === 'string' ? problem.content : JSON.stringify(problem.content || '');
    try { const parsed = JSON.parse(statement); statement = String(parsed.zh || parsed['zh-CN'] || Object.values(parsed)[0] || statement); } catch { /* Plain Markdown is normal. */ }
    problems.push({ pid, title: String(problem.title || `题目 #${pid}`).slice(0, 200),
      tags: Array.isArray(problem.tag) ? problem.tag.map(String).slice(0, 20) : [],
      statementExcerpt: statement.slice(0, 3000), sourceUrl: client.sourceUrl(`p/${pid}`) });
  }
  const uidMap = new Map(students.map((student) => [student.originalUid, student.uid]));
  const analyses = buildStudentAnalyses(selected.map((row) => ({ ...row, uid: uidMap.get(row.uid) })), {
    ...options, startAt, endAt, acceptedScoreThreshold: 100, contests, trainingProblemIds: new Set(),
  });
  warnings.unshift(anonymized
    ? '这是外部匿名测试快照：未导入本站用户、题库或评测记录，且不纳入本站阶段总结。教师点评默认为空。'
    : '这是外部名称保留测试快照：名称来自外站公开显示信息，内部 UID 已重新编号，未与本站同名用户绑定；数据不纳入本站阶段总结。教师点评默认为空。');
  warnings.push('普通提交不携带训练归属时，不根据题目相似性猜测训练活动。代码采样规则在导入时锁定，改变规则后请重新读取。');
  return { startAt, endAt, analyses, samples, recordCount: selected.length, candidateCount: candidates.length,
    source: { baseUrl: client.baseUrl, domainId: client.domainId, anonymized, recentEvidenceIncluded: Boolean(query.includeRecentEvidence), students, problems, warnings, codeSampleSettings: sampleSettings } };
}
