import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { sortingFixture } from './sorting-fixture.mjs';

// 跨年目录共 20 期，团队配置为前 1、后 6。所有请求仅使用内存夹具。
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(5000);
  const { workspace, weekly, identity, summary } = sortingFixture();
  const day = (offset) => new Date(Date.UTC(2026, 8, 28 + offset)).toISOString().slice(0, 10);
  const [current, next] = workspace.periods;
  const periods = Array.from({ length: 20 }, (_, i) => ({
    ...current, id: i === 13 ? current.id : i === 14 ? next.id : crypto.randomUUID(),
    startOn: day(i * 7), endOn: day(i * 7 + 6),
  }));
  workspace.today = '2026-12-28';
  workspace.periods = periods;
  workspace.periodWindow = { before: 1, after: 6, version: 0 };
  workspace.personalPreferences.completedMode = 'period';
  workspace.categories = ['not_started', 'in_progress', 'completed'].map((status, position) => ({
    id: crypto.randomUUID(), ownerId: identity.id, name: ['未开始', '进行中', '已完成'][position], status, isDefault: true, position, version: 0,
  }));
  workspace.categoryPeriodFilters = [workspace.categories[0].id];
  workspace.tasks.at(-1).status = 'completed';
  const notifications = { accountId: identity.id, cursor: '0', page: 1, total: 0, messages: [] };
  const writes = [], errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (!pathname.startsWith('/api/')) {
      const file = pathname.startsWith('/assets/') ? pathname : '/index.html';
      return route.fulfill({ path: fileURLToPath(new URL('../dist' + file, import.meta.url)) });
    }
    if (route.request().method() !== 'GET') writes.push(pathname);
    const json = { me: identity, notifications, workspace, summary, history: [], weekly: {
      ...weekly, summaryPeriod: periods.find((row) => row.id === searchParams.get('summaryPeriodId')),
      planPeriod: periods.find((row) => row.id === searchParams.get('planPeriodId')),
    } }[pathname.split('/').pop()];
    return route.fulfill({ status: json ? 200 : 404, json: json ?? {} });
  });

  const base = 'http://127.0.0.1:50987';
  const selector = (name) => page.getByLabel(name, { exact: true }).first();
  const displayed = async (control) => {
    await control.waitFor();
    return control.locator('option').evaluateAll((options) => options.filter((o) => /^\d{4}-/.test(o.textContent)).map((o) => o.value));
  };
  const expected = periods.slice(12).map((row) => row.id);
  const openRange = (control) => control.selectOption('browse');
  const apply = () => page.getByRole('button', { name: '应用范围' }).click();
  const mark = (i) => page.locator('.v2-period-options button').filter({ hasText: periods[i].startOn }).click();
  await page.goto(base + '/weekly-plans');
  const left = selector('总结区间'), right = selector('计划区间');
  assert.deepEqual(await displayed(left), expected);
  assert.deepEqual(await displayed(right), expected);

  // 选择展示范围左端时，联动到范围外的上一期；单独查看全部时不改变团队范围。
  await right.selectOption(periods[12].id);
  await page.waitForFunction((id) => document.querySelector('[aria-label="总结区间"]').value === id, periods[11].id);
  assert.deepEqual(await displayed(left), [periods[11].id, ...expected]);
  await openRange(left);
  const search = selector('查找区间');
  await search.waitFor();
  await page.waitForFunction(() => {
    const list = document.querySelector('.v2-period-options');
    const chosen = list.querySelector('[aria-pressed=true]').getBoundingClientRect();
    return chosen.top >= list.getBoundingClientRect().top && chosen.bottom <= list.getBoundingClientRect().bottom;
  });
  await search.fill('2026-12-32');
  await page.getByText('未找到匹配的日期区间').waitFor();
  await search.fill('2027/1/1');
  assert.equal(await page.locator('.v2-period-options button').count(), 1);
  assert.match(await page.locator('.v2-period-options button').innerText(), /2026-12-28 — 2027-01-03/);
  await mark(13);
  await search.fill('2026-10-01');
  await mark(0);
  await apply();
  const custom = periods.slice(0, 14).map((row) => row.id);
  assert.deepEqual(await displayed(left), custom);
  assert.deepEqual(await displayed(right), custom);
  assert.equal(await left.inputValue(), periods[11].id);
  await left.selectOption(periods[0].id);
  assert.equal(await right.inputValue(), periods[1].id);

  // 往返保留周报范围，项目不继承，刷新清空。
  await page.locator('.v2-project-link').first().click();
  assert.deepEqual(await displayed(selector('任务日期区间')), expected);
  await page.getByRole('button', { name: '← 返回周报与周计划' }).click();
  assert.deepEqual(await displayed(left), custom);
  assert.equal(await left.inputValue(), periods[0].id);
  await page.reload();
  assert.deepEqual(await displayed(left), expected);

  await page.goto(base + '/work');
  assert.deepEqual(await displayed(selector('汇总日期区间')), expected);
  await page.locator('.v2-project-link').first().click();
  assert.deepEqual(await displayed(selector('任务日期区间')), expected);
  await page.getByRole('button', { name: '＋ 批量新增' }).click();
  const first = selector('日期区间 1');
  assert.deepEqual(await displayed(first), expected);
  await selector('本周期预计投入（人天）1').fill('2');
  await openRange(first);
  await selector('查找区间').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await selector('本周期预计投入（人天）1').inputValue(), '2');
  await openRange(first);
  await mark(0);
  await apply();
  assert.deepEqual(await displayed(first), [periods[0].id, current.id]);
  assert.equal(await selector('本周期预计投入（人天）1').inputValue(), '2');
  await first.selectOption(periods[0].id);
  assert.equal(await first.inputValue(), periods[0].id);
  assert.equal(await selector('本周期预计投入（人天）1').inputValue(), '');
  await page.getByRole('button', { name: '＋ 追加安排' }).first().click();
  const second = selector('日期区间 2');
  assert.ok(await second.locator('option').filter({ hasText: '2026-09-28' }).evaluate((option) => option.disabled));
  await openRange(second);
  await page.getByRole('button', { name: '全选', exact: true }).click();
  await apply();
  assert.equal((await displayed(first)).length, 20);
  await openRange(first);
  await page.getByRole('button', { name: '恢复默认' }).click();
  assert.deepEqual(await displayed(first), [periods[0].id, ...expected]);
  await page.reload();

  await page.goto(base + '/personal');
  assert.deepEqual(await displayed(selector('未开始项目周期')), expected);
  const completed = selector('完成日期区间');
  assert.deepEqual(await displayed(completed), expected);
  await openRange(completed);
  await mark(2);
  await mark(5);
  await apply();
  assert.deepEqual(await displayed(selector('未开始项目周期')), [...periods.slice(2, 6).map((row) => row.id), current.id]);
  await completed.selectOption('unknown');
  assert.equal(await completed.inputValue(), 'unknown');

  // 范围仅剩当前期，右栏下期仍保留，已有排期不丢失。
  workspace.periodWindow = { before: 0, after: 0, version: 1 };
  await page.goto(base + '/weekly-plans');
  assert.deepEqual(await displayed(left), [current.id]);
  assert.deepEqual(await displayed(right), [current.id, next.id]);
  await page.goto(base + '/work?project=' + workspace.projects[0].id);
  await page.locator('.nt-table .nt-link').first().click();
  assert.deepEqual(await displayed(first), [current.id]);
  assert.deepEqual(await displayed(second), [current.id, next.id]);
  assert.equal(await second.inputValue(), next.id);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  console.log('日期范围回归通过：周报联动、跨年历史、项目、任务排期、个人筛选、零范围、临时圈选、页面隔离及刷新恢复。');
} finally { await browser.close(); }
