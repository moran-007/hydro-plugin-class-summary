import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
vi.mock('hydrooj', () => ({ PERM: { PERM_VIEW: 1n } }));
import { applyProfileLearning } from '../src/profile-learning';
const nunjucks = createRequire(import.meta.url)('nunjucks');
describe('native learning-data profile extension', () => {
  it('merges its provider only into the authenticated own profile without needing points', async () => {
    const events = new Map(); applyProfileLearning({ on: (event: string, callback: any) => events.set(event, callback) });
    const hook = events.get('handler/after/UserDetail#get');
    const h = { domain: { _id: 'school' }, user: { _id: 3, hasPerm: () => true }, url: () => '/d/school/class-summary/learning-data',
      response: { template: 'user_detail.html', body: { isSelfProfile: true, udoc: { _id: 3 }, learningData: { pointsFrameUrl: '/points/learning-data' } } } };
    await hook(h); expect(h.response.body.learningData).toMatchObject({ pointsFrameUrl: '/points/learning-data', practiceFrameUrl: '/d/school/class-summary/learning-data' });
    for (const change of [{ isSelfProfile: false }, { isSelfProfile: true, udoc: { _id: 9 } }]) {
      const body: any = { ...h.response.body, ...change, learningData: undefined }; await hook({ ...h, response: { template: 'user_detail.html', body } });
      expect(body.learningData).toBeUndefined();
    }
  });
  it('renders the stock tab classes, prefers the collaborative frame, and never overrides the native profile template', () => {
    expect(existsSync('templates/user_detail.html')).toBe(false);
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(path.resolve('templates')), { autoescape: true });
    const data = { isSelfProfile: true, learningData: { pointsFrameUrl: '/points/learning-data', practiceFrameUrl: '/class-summary/learning-data' } };
    const html = env.render('partials/user_detail/hydro_learning_data.html', data);
    expect((html.match(/data-learning-data-tab/g) || [])).toHaveLength(1); expect(html).toContain('src="/points/learning-data"');
    expect(html).toContain('class="section__tab-item"');
    expect(env.render('partials/user_detail/hydro_learning_data.html', { ...data, isSelfProfile: false }).trim()).toBe('');
    const onlySummary = env.render('partials/user_detail/hydro_learning_data.html', { isSelfProfile: true, learningData: { practiceFrameUrl: '/class-summary/learning-data' } });
    expect(onlySummary).toContain('src="/class-summary/learning-data"');
  });
});
