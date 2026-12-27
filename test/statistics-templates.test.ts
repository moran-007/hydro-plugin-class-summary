import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildStatistics, statisticsRange } from '../src/statistics';
import { statisticsDisplay } from '../src/statistics-display';
const nunjucks = createRequire(import.meta.url)('nunjucks');
const layoutLoader = new nunjucks.Loader();
layoutLoader.getSource = (name: string) => name === 'layout/basic.html' ? { src: '{% block content %}{% endblock %}', path: name } : null;
const env = new nunjucks.Environment([
  layoutLoader,
  new nunjucks.FileSystemLoader(path.resolve('templates')),
], { autoescape: true });
describe('statistics HTML rendering', () => {
  it.each(['student', 'class', 'domain'])('renders the actual %s page with safe escaping', scope => {
    const range = statisticsRange({ period: 'year', date: '2026-10-16' }, 'Asia/Shanghai');
    const data = buildStatistics([], range, 'week', [3]);
    const html = env.render('class_summary_statistics.html', { ...data, display: statisticsDisplay(data.days, data.series, range, new Date('2026-10-16T07:00:00Z')),
      scope: { kind: scope, name: '<script>name</script>', uid: 3, classId: 'points:a' }, range,
      portrait: { ...data.portrait, manual: { tags: ['test'], note: '<script>note</script>' }, topics: [] },
      classrooms: [], view: { weeks: data.weeks, chart: data.chart, query: { scope, uid: 3 } }, problems: [], metricDefinitions: {}, problemPagination: {},
    });
    expect(html).toContain('做题日历'); expect(html).toContain('提交与通过对比');
    expect(html).not.toContain('<script>name'); expect(html).not.toContain('<script>note');
    expect(html).toContain('cs-stats-visuals'); expect(html).toContain('每格一周');
    expect(html).not.toContain('aria-label="2026-12-31');
    if (scope === 'class') expect(html).toContain('statisticsAction');
  });
  it('renders points classes with manual pull and independent classes with an editor', () => {
    const html = env.render('class_summary_statistics_classes.html', { canCreate: true, classrooms: [
      { id: 'points:one', source: 'points', uids: [3], name: '积分班' },
      { id: 'summary:two', source: 'summary', uids: [], canEdit: true, name: '独立班' },
    ] });
    expect(html).toContain('手动拉取 / 同步'); expect(html).toContain('编辑总结插件名单');
    expect(html).toContain('name="classId" value="points:one"');
  });
});
