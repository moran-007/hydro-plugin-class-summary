import { beforeEach, describe, expect, it, vi } from 'vitest';
import { statisticsRange } from '../src/statistics';
const mocks = vi.hoisted(() => ({ collections: new Map<string, any>() }));
vi.mock('hydrooj', () => ({ db: { collection: (name: string) => {
  if (!mocks.collections.has(name)) mocks.collections.set(name, { find: vi.fn(), findOne: vi.fn(), updateOne: vi.fn(), insertOne: vi.fn(), aggregate: vi.fn() });
  return mocks.collections.get(name);
}, ensureIndexes: vi.fn() }, RecordModel: { coll: { aggregate: vi.fn(() => ({ toArray: async () => [] })) } }, STATUS: { STATUS_ACCEPTED: 1 }, nanoid: () => 'id' }));
vi.mock('../src/hydro-api', () => ({ normalizeObjectId: (text: string) => `oid:${text}` }));
import { StatisticsModel, statisticsPipeline, canReadSummaryClassroom, canManageSummaryClassroom } from '../src/statistics-model';
const coll = (name: string) => mocks.collections.get(name);
const points = { id: 'points:one', source: 'points' as const, domainId: 'd1', name: '积分班', uids: [3, 4], teacherUids: [6], createdBy: 2 };
beforeEach(() => vi.clearAllMocks());
describe('statistics storage and points adapter', () => {
  it('queries one trusted domain with an exact exclusive range, excluding internal runs', () => {
    const range = statisticsRange({ period: 'month', date: '2026-10-16' }, 'Asia/Shanghai');
    const pipeline = statisticsPipeline('d1', range, [], 1);
    expect(pipeline[0].$match).toMatchObject({ domainId: 'd1', uid: { $in: [] }, pid: { $gt: 0 } });
    expect(pipeline[0].$match!._id.$gte < pipeline[0].$match!._id.$lt).toBe(true);
    expect(pipeline[0].$match!.contest.$nin).toHaveLength(4);
    expect(JSON.stringify(pipeline)).not.toMatch(/\$code|\$score/);
    expect(JSON.stringify(pipeline)).toContain('Asia/Shanghai');
    expect(statisticsPipeline('d1', range, undefined, 1)[0].$match!.uid).toEqual({ $gt: 1 });
    expect(() => statisticsPipeline('', range, [3], 1)).toThrow();
  });
  it('can run with no points classrooms or points plugin installed', async () => {
    for (const name of ['class_summary.classroom', 'points.classroom']) coll(name).find.mockReturnValue({ sort: () => ({ toArray: async () => [] }) });
    expect(await StatisticsModel.listClasses('d1', 3, false)).toEqual([]);
    expect(coll('points.classroom').find).toHaveBeenCalledWith({ domainId: 'd1', $or: [{ createdBy: 3 }, { teacherUids: 3 }] });
    expect(coll('points.classroom').updateOne).not.toHaveBeenCalled();
  });
  it('syncs repeatedly by stable source identity and never writes points data', async () => {
    await StatisticsModel.pullPointsClass(points, 6); await StatisticsModel.pullPointsClass(points, 6);
    const calls = coll('class_summary.classroom').updateOne.mock.calls;
    expect(calls[0][0]).toEqual({ domainId: 'd1', pointsSourceId: 'one' });
    expect(calls[0][0]).toEqual(calls[1][0]);
    expect(calls[0][1].$set).toMatchObject({ uids: [3, 4], teacherUids: [6], syncedBy: 6 });
    expect(coll('points.classroom').updateOne).not.toHaveBeenCalled();
    expect(coll('points.classroom').insertOne).not.toHaveBeenCalled();
  });
  it('distinguishes reading assigned classes from editing independent lists', () => {
    expect(canReadSummaryClassroom(points, 6, false)).toBe(true);
    expect(canReadSummaryClassroom(points, 3, false)).toBe(false);
    expect(canManageSummaryClassroom(points, 6, false)).toBe(false);
    expect(canManageSummaryClassroom({ ...points, source: 'summary', createdBy: 6 }, 6, false)).toBe(true);
  });
});
