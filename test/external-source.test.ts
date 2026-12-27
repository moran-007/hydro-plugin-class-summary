import { describe, expect, it, vi } from 'vitest';
import { collectExternalData, discoverExternalStudents, ExternalPermissionError, externalBaseUrl, externalOriginalUidForDisplay, externalRecordTime, externalSessionUsers, isPublicExternalAddress } from '../src/external-source';
import type { ExternalReader, ExternalRequest } from '../src/external-source';

const rid = (minute: number) => Math.floor(Date.parse(`2026-08-30T08:${String(minute).padStart(2, '0')}:00Z`) / 1000).toString(16) + '0000000000000000';
const record = (minute: number, uid = 1493, status = 1, pid = 323, contest?: string) => ({
  _id: rid(minute), uid, pid, status, score: status === 1 ? 100 : 0, lang: 'cc.cc14o2', domainId: 'yufa', contest,
});
const query: ExternalRequest = { mode: 'latest', hours: 2, maxStudents: 3, maxRecords: 500, maxPages: 10, includeActivities: true, uids: [] };
const options = { acceptedStatus: 1, activeGapMinutes: 15, statusKinds: { wa: [2], ce: [7], tle: [3] } };
function fixture(rows = [record(15), record(12, 705, 2), record(10, 705, 1, 322)]) {
  const client: ExternalReader = {
    baseUrl: 'https://example.com/d/yufa/', domainId: 'yufa', sourceUrl: (path) => `https://example.com/d/yufa/${path}`,
    list: vi.fn(async (page) => ({ all: true, rdocs: page === 1 ? rows : [] })),
    record: vi.fn(async (id) => ({ rdoc: { ...rows.find((row) => row._id === id), code: `#include <iostream>\nint main(){std::cout<<"${id}";}` } })),
    problem: vi.fn(async (pid) => ({ pdoc: { docId: pid, domainId: 'yufa', title: `外站题目 ${pid}`, tag: ['循环'], content: '真实题面' } })),
  };
  return client;
}

describe('external endpoint boundary', () => {
  it('normalizes only scoped HTTPS Hydro domains', () => {
    expect(externalBaseUrl('https://example.com/d/yufa')).toBe('https://example.com/d/yufa/');
    expect(externalBaseUrl('https://judge.example.com/d/pythonpractice/')).toBe('https://judge.example.com/d/pythonpractice/');
    for (const url of ['http://example.com/d/yufa/', 'https://user:pass@example.com/d/yufa/', 'https://example.com:8443/d/yufa/',
      'https://example.com/d/yufa/?allDomain=true', 'https://example.com/d/yufa/#x', 'https://example.com/d/yufa/../admin', 'file:///d/yufa/']) {
      expect(() => externalBaseUrl(url)).toThrow();
    }
  });
  it('rejects local, metadata, private, mapped and reserved network addresses', () => {
    for (const address of ['127.0.0.1', '0.0.0.0', '10.1.1.1', '172.16.0.1', '192.168.1.1', '169.254.169.254',
      '100.100.100.200', '224.0.0.1', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', '2001:db8::1', '2002:7f00:1::']) {
      expect(isPublicExternalAddress(address)).toBe(false);
    }
    expect(isPublicExternalAddress('8.8.8.8')).toBe(true);
    expect(isPublicExternalAddress('2606:4700:4700::1111')).toBe(true);
  });
  it('uses submission ObjectId time, not judge time', () => {
    expect(externalRecordTime(rid(15)).toISOString()).toBe('2026-08-30T08:15:00.000Z');
    expect(() => externalRecordTime('../../login')).toThrow();
  });
});

describe('read-only external data normalization', () => {
  it('uses the configured external domain dynamically when that domain grants access', async () => {
    const rows = [{ ...record(15, 705), domainId: 'pythonpractice' }];
    const client: ExternalReader = {
      baseUrl: 'https://judge.example.com/d/pythonpractice/',
      domainId: 'pythonpractice',
      sourceUrl: (path) => `https://judge.example.com/d/pythonpractice/${path}`,
      list: vi.fn(async (page) => ({ all: true, rdocs: page === 1 ? rows : [] })),
      record: vi.fn(async () => ({ rdoc: { ...rows[0], code: 'int main(){return 0;}' } })),
      problem: vi.fn(async () => ({ pdoc: { docId: 323, domainId: 'pythonpractice', title: 'Python 练习域题目' } })),
    };
    const result = await collectExternalData(client, { ...query, uids: [705] }, options, {});
    expect(result.source).toMatchObject({
      baseUrl: 'https://judge.example.com/d/pythonpractice/',
      domainId: 'pythonpractice',
    });
    expect(result.source.problems[0]).toMatchObject({
      title: 'Python 练习域题目',
      sourceUrl: 'https://judge.example.com/d/pythonpractice/p/323',
    });
    expect(result.samples[0].codes[0].sourceUrl).toBe(`https://judge.example.com/d/pythonpractice/record/${rows[0]._id}`);
  });
  it('discovers verified learner names from list metadata without reading source or problems', async () => {
    const rows = [record(15, 1493), record(12, 705, 2), record(10, 705, 1, 322)];
    const client = fixture(rows);
    client.list = vi.fn(async (page) => ({ all: true, rdocs: page === 1 ? rows : [], udict: page === 1 ? {
      705: { _id: 705, uname: '张 三' }, 1493: { _id: 1493, uname: '李四' },
    } : {} }));
    const result = await discoverExternalStudents(client, query);
    expect(result.recordCount).toBe(3);
    expect(result.candidates).toMatchObject([
      { uid: 705, name: '张 三', submissionCount: 2, problemCount: 2 },
      { uid: 1493, name: '李四', submissionCount: 1, problemCount: 1 },
    ]);
    expect(client.record).not.toHaveBeenCalled();
    expect(client.problem).not.toHaveBeenCalled();
  });
  it('does not cap an explicit verified learner selection with the legacy sampling limit', async () => {
    const rows = [record(15, 1493), record(12, 705), record(10, 806)];
    const result = await collectExternalData(fixture(rows), { ...query, maxStudents: 1, uids: [1493, 705, 806] }, options, {});
    expect(result.source.students).toHaveLength(3);
    expect(result.recordCount).toBe(3);
  });
  it('collects complete records with anonymous session-scoped identities and correct source links', async () => {
    const client = fixture(); const result = await collectExternalData(client, query, options, {});
    expect(result.recordCount).toBe(3);
    expect(result.candidateCount).toBe(2);
    expect(result.source.anonymized).toBe(true);
    expect(result.source.students).toEqual([{ uid: 2, originalUid: 705, name: '外部学员 01' }, { uid: 3, originalUid: 1493, name: '外部学员 02' }]);
    expect(result.analyses[0].facts).toMatchObject({ attempted: 2, solved: 1, submissions: 2, wa: 1 });
    expect(result.source.problems.every((problem) => problem.sourceUrl?.startsWith(client.baseUrl))).toBe(true);
    expect(result.samples.flatMap((student) => student.codes).every((code) => code.sourceUrl === `${client.baseUrl}record/${code.rid}`)).toBe(true);
    expect(client.list).toHaveBeenCalledTimes(2);
    expect(externalSessionUsers({ externalSource: { ...result.source, importId: 'x', importedAt: new Date() } }, [2]))
      .toEqual({ 2: { uname: '外部学员 01' } });
    expect(externalSessionUsers({ externalSource: { ...result.source, importId: 'x', importedAt: new Date() } }, [89])).toEqual({});
    expect(externalOriginalUidForDisplay({ externalSource: { ...result.source, importId: 'x', importedAt: new Date() } }, 2)).toBeUndefined();
    expect(externalSessionUsers({}, [2])).toBeNull();
  });
  it('can preserve verified external display names without binding local user IDs', async () => {
    const rows = [record(15), record(12, 705, 2), record(10, 705, 1, 322)];
    const client = fixture(rows);
    client.list = vi.fn(async (page) => ({
      all: true,
      rdocs: page === 1 ? rows : [],
      udict: page === 1 ? {
        705: { _id: 705, uname: ' 外站学员\n甲 ' },
        1493: { _id: 1493, uname: '外站学员乙' },
      } : {},
    }));
    const result = await collectExternalData(client, { ...query, anonymizeStudents: false }, options, {});
    expect(result.source.anonymized).toBe(false);
    expect(result.source.students).toEqual([
      { uid: 2, originalUid: 705, name: '外站学员 甲' },
      { uid: 3, originalUid: 1493, name: '外站学员乙' },
    ]);
    expect(result.source.students.map((student) => student.uid)).toEqual([2, 3]);
    expect(externalSessionUsers({ externalSource: { ...result.source, importId: 'x', importedAt: new Date() } }, [2]))
      .toEqual({ 2: { uname: '外站学员 甲' } });
    expect(externalOriginalUidForDisplay({ externalSource: { ...result.source, importId: 'x', importedAt: new Date() } }, 2)).toBe(705);
  });
  it('does not trust a display name whose user document belongs to another UID', async () => {
    const rows = [record(15, 705)]; const client = fixture(rows);
    client.list = vi.fn(async (page) => ({ all: true, rdocs: page === 1 ? rows : [],
      udict: page === 1 ? { 705: { _id: 1493, uname: '错误关联名称' } } : {} }));
    const result = await collectExternalData(client, { ...query, anonymizeStudents: false }, options, {});
    expect(result.source.students[0]).toEqual({ uid: 2, originalUid: 705, name: '外站 UID 705' });
    expect(result.source.warnings.join(' ')).toContain('不会查询或绑定本站同号用户');
  });
  it('does not misclassify homework as normal problems', async () => {
    const tid = '6a0497c2adac2dec62345895'; const rows = [record(15, 705, 1, 323, tid)]; const client = fixture(rows);
    client.record = vi.fn(async () => ({ rdoc: { ...rows[0], code: 'int main(){}' }, tdoc: { docId: tid, title: '数学题', rule: 'homework' } }));
    const result = await collectExternalData(client, query, options, {});
    expect(result.analyses[0].activities[0]).toMatchObject({ type: 'homework', label: '数学题' });
  });
  it('stops if an activity cannot be verified', async () => {
    await expect(collectExternalData(fixture([record(15, 705, 1, 323, '6a0497c2adac2dec62345895')]), query, options, {})).rejects.toThrow('活动来源');
  });
  it('never silently imports a truncated page range', async () => {
    const client = fixture();
    await expect(collectExternalData(client, { ...query, maxPages: 1 }, options, {})).rejects.toThrow('尚未覆盖');
    expect(client.record).not.toHaveBeenCalled();
  });
  it('stops before reading source when record count exceeds its cap', async () => {
    const client = fixture();
    await expect(collectExternalData(client, { ...query, maxRecords: 1 }, options, {})).rejects.toThrow('未保存不完整数据');
    expect(client.record).not.toHaveBeenCalled();
  });
  it('refuses non-progressing pagination and missing all-activity confirmation', async () => {
    const client = fixture(); client.list = vi.fn(async () => ({ all: true, rdocs: [record(15)] }));
    await expect(collectExternalData(client, query, options, {})).rejects.toThrow('分页未向前');
    client.list = vi.fn(async () => ({ all: false, rdocs: [record(15)] }));
    await expect(collectExternalData(client, query, options, {})).rejects.toThrow('全部活动');
  });
  it('rejects foreign domains and cross-student source details', async () => {
    const client = fixture(); client.list = vi.fn(async () => ({ all: true, rdocs: [{ ...record(15), domainId: 'another' }] }));
    await expect(collectExternalData(client, query, options, {})).rejects.toThrow('所属域');
    const wrongCode = fixture(); wrongCode.record = vi.fn(async (id) => ({ rdoc: { ...record(15), _id: id, uid: 9999, code: 'wrong student' } }));
    await expect(collectExternalData(wrongCode, query, options, {})).rejects.toThrow('详情与列表归属');
  });
  it('keeps facts without inventing source when the site hides code', async () => {
    const rows = [record(15)]; const client = fixture(rows);
    client.record = vi.fn(async () => ({ rdoc: { ...rows[0], code: '' } }));
    const result = await collectExternalData(client, query, options, {});
    expect(result.analyses[0].facts.submissions).toBe(1);
    expect(result.samples[0].codes).toEqual([]);
    expect(result.source.warnings.join(' ')).toContain('无可读取源码');
  });
  it('keeps custom-test facts, skips permission-limited source and selects a readable replacement', async () => {
    const homework = '6a0497c2adac2dec62345895';
    const zero = '000000000000000000000000';
    const rows = [
      record(18, 705, 1, 323, homework),
      record(17, 705, 7, 324, zero),
      record(16, 705, 2, 325, homework),
      record(15, 705, 1, 325, homework),
    ];
    const client = fixture(rows);
    client.record = vi.fn(async (id) => {
      const row = rows.find((item) => item._id === id)!;
      if (row.contest === zero) throw new ExternalPermissionError();
      return { rdoc: { ...row, code: `#include <iostream>\nint main(){return ${row.pid};}` },
        tdoc: { docId: homework, title: '第五课 - if 语句', rule: 'homework' } };
    });
    const result = await collectExternalData(client, { ...query, uids: [705] }, options,
      { minCodeSamples: 2, maxCodeSamples: 2, codeSampleSelection: 'balanced' });
    expect(result.analyses[0].facts).toMatchObject({ submissions: 4, ce: 1, wa: 1 });
    expect(result.analyses[0].activities).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'problem', submissions: 1 }),
      expect.objectContaining({ type: 'homework', submissions: 3 }),
    ]));
    expect(result.samples[0].codes).toHaveLength(2);
    expect(result.samples[0].codes.map((sample) => sample.rid)).not.toContain(rows[1]._id);
    expect(result.source.warnings.join(' ')).toContain('源码权限限制');
    expect(client.record).toHaveBeenCalledWith(rows[1]._id);
  });
  it('preserves list facts when every selected custom-test source is permission-limited', async () => {
    const rows = [record(15, 705, 7, 323, '000000000000000000000000')];
    const client = fixture(rows);
    client.record = vi.fn(async () => { throw new ExternalPermissionError(); });
    const result = await collectExternalData(client, { ...query, uids: [705] }, options, { minCodeSamples: 1, maxCodeSamples: 1 });
    expect(result.analyses[0].facts).toMatchObject({ submissions: 1, ce: 1 });
    expect(result.analyses[0].activities[0]).toMatchObject({ type: 'problem', submissions: 1 });
    expect(result.samples[0].codes).toEqual([]);
    expect(result.source.warnings.join(' ')).toContain('源码权限限制');
    expect(result.source.warnings.join(' ')).toContain('少于软目标');
  });
  it('reads a custom-test record when the external account has source permission', async () => {
    const rows = [record(15, 705, 1, 323, '000000000000000000000000')];
    const result = await collectExternalData(fixture(rows), { ...query, uids: [705] }, options,
      { minCodeSamples: 1, maxCodeSamples: 1 });
    expect(result.analyses[0].facts).toMatchObject({ submissions: 1, solved: 1 });
    expect(result.analyses[0].activities[0]).toMatchObject({ type: 'problem', submissions: 1 });
    expect(result.samples[0].codes).toHaveLength(1);
    expect(result.source.warnings.join(' ')).not.toContain('源码权限限制');
  });
  it('supports a single code sample and explicitly reports the soft target gap', async () => {
    const result = await collectExternalData(fixture([record(15)]), query, options, { minCodeSamples: 3, maxCodeSamples: 8 });
    expect(result.samples[0].codes).toHaveLength(1);
    expect(result.source.warnings.join(' ')).toContain('少于软目标');
  });
  it('uses older external code only after explicit confirmation and never adds it to class facts', async () => {
    const rows=[record(15,1493,1,323),record(12,1493,2,322)];
    const result=await collectExternalData(fixture(rows),{...query,mode:'custom',startAt:new Date('2026-08-30T08:13:00Z'),endAt:new Date('2026-08-30T08:16:00Z'),includeRecentEvidence:true},options,{minCodeSamples:2,maxCodeSamples:8});
    expect(result.recordCount).toBe(1);
    expect(result.analyses[0].facts.submissions).toBe(1);
    expect(result.samples[0].codes).toHaveLength(2);
    expect(result.samples[0].codes.filter(code=>code.evidenceScope==='recent-history')).toHaveLength(1);
    expect(result.source.warnings.join(' ')).toContain('不计入本堂统计');
  });
  it('does not continue listing history when class code already meets the soft target', async () => {
    const client=fixture([record(15),record(12)]);
    await collectExternalData(client,{...query,mode:'custom',startAt:new Date('2026-08-30T08:13:00Z'),endAt:new Date('2026-08-30T08:16:00Z'),includeRecentEvidence:true},options,{minCodeSamples:1,maxCodeSamples:8});
    expect(client.list).toHaveBeenCalledTimes(1);
    expect(client.record).toHaveBeenCalledTimes(1);
  });
  it('filters explicit UIDs without importing other users into the snapshot', async () => {
    const result = await collectExternalData(fixture(), { ...query, uids: [1493] }, options, {});
    expect(result.recordCount).toBe(1); expect(result.source.students[0].originalUid).toBe(1493);
    await expect(collectExternalData(fixture(), { ...query, uids: [9999] }, options, {})).rejects.toThrow('没有记录');
  });
  it('filters the requested time range and stops at the older boundary', async () => {
    const client = fixture();
    const result = await collectExternalData(client, { ...query, mode: 'custom', startAt: new Date('2026-08-30T08:13:00Z'), endAt: new Date('2026-08-30T08:16:00Z') }, options, {});
    expect(result.recordCount).toBe(1); expect(client.list).toHaveBeenCalledTimes(1);
  });
  it('refuses mismatched problem metadata and marks source truncation', async () => {
    const client = fixture([record(15)]); client.problem = vi.fn(async () => ({ pdoc: { docId: 323, domainId: 'other' } }));
    await expect(collectExternalData(client, query, options, {})).rejects.toThrow('题目信息归属');
    const long = fixture([record(15)]); long.record = vi.fn(async () => ({ rdoc: { ...record(15), code: 'a'.repeat(17000) } }));
    const result = await collectExternalData(long, query, options, {});
    expect(result.samples[0].codes[0]).toMatchObject({ truncated: true });
    expect(result.samples[0].codes[0].code).toHaveLength(16000);
  });
});
