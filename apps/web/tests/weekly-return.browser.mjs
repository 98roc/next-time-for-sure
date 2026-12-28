import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { sortingFixture } from './sorting-fixture.mjs';

// 只用本地构建与内存夹具，覆盖首次进入、跨入口返回和筛选恢复。
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(4000);
  const fixture = sortingFixture(), { workspace, weekly, identity, summary } = fixture;
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  weekly.peopleOrder = { ids: [identity.id], manual: false, version: 0 };
  const earlier = { ...workspace.periods[0], id: crypto.randomUUID(), startOn: '2026-10-12', endOn: '2026-10-18' };
  weekly.taskOrders.push(...weekly.taskOrders.filter((row) => row.periodId === workspace.periods[0].id)
    .map((row) => ({ ...row, periodId: earlier.id })));
  workspace.periods.unshift(earlier);
  const notifications = { accountId: identity.id, cursor: '0', page: 1, total: 0, messages: [] };
  await page.route('**/*', (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (!pathname.startsWith('/api/')) {
      const file = pathname.startsWith('/assets/') ? pathname : '/index.html';
      return route.fulfill({ path: fileURLToPath(new URL('../dist' + file, import.meta.url)) });
    }
    const json = { me: identity, notifications, workspace, weekly: { ...weekly, summaryPeriod: workspace.periods.find((row) => row.id === searchParams.get('summaryPeriodId')), planPeriod: workspace.periods.find((row) => row.id === searchParams.get('planPeriodId')) }, summary }[pathname.split('/').pop()];
    return route.fulfill({ status: json ? 200 : 404, json: json ?? {} });
  });
  await page.goto('http://127.0.0.1:50987/weekly-plans');
  const main = page.locator('main'), link = page.locator('.v2-project-link');
  const top = () => main.evaluate((element) => element.scrollTop);
  const period = page.getByLabel('总结区间', { exact: true });
  await page.getByRole('button', { name: '按人员', exact: true }).click();
  await link.nth(4).scrollIntoViewIfNeeded();
  const y = await top();
  assert.ok(y > 0);
  await link.nth(4).click();
  await page.locator('.nt-tabs').waitFor();
  await page.goBack();
  await page.locator('.w-task-row').first().waitFor();
  assert.equal(await page.locator('.w-segment [aria-pressed=true]').innerText(), '按人员');
  await page.waitForFunction((position) => Math.abs(document.querySelector('main').scrollTop - position) < 3, y);

  // 切换区间及筛选后从页内按钮返回，项目页签切换不额外占用历史条目。
  await period.selectOption(earlier.id);
  await page.getByLabel('筛选项目').selectOption({ index: 4 });
  await page.waitForFunction(() => document.querySelectorAll('.v2-project-link').length === 2);
  await link.first().click();
  await page.locator('.nt-tabs button').nth(1).click();
  await page.getByRole('button', { name: '← 返回周报与周计划' }).click();
  await page.locator('.w-toolbar').waitFor();
  assert.equal(await period.inputValue(), earlier.id);
  assert.equal(await page.getByLabel('计划区间', { exact: true }).inputValue(), workspace.periods[1].id);
  assert.equal(await page.getByLabel('筛选项目').inputValue(), workspace.projects[3].id);
  assert.equal(await page.locator('.w-segment [aria-pressed=true]').innerText(), '按人员');
  // 从侧栏重新进入周报使用本期默认视角。项目汇总的详情入口仍返回项目汇总。
  await page.locator('a[href="/work"]').first().click();
  // 项目汇总有独立的日期和临时范围，详情页签切换不增加返回步数。
  const overviewPeriod = page.getByLabel('汇总日期区间', { exact: true });
  await overviewPeriod.selectOption('browse');
  await page.locator('.v2-period-options button').filter({ hasText: earlier.startOn }).click();
  await page.locator('.v2-period-options button').filter({ hasText: workspace.periods[1].startOn }).click();
  await page.getByRole('button', { name: '应用范围' }).click();
  await overviewPeriod.selectOption(earlier.id);
  const target = link.nth(6);
  await target.scrollIntoViewIfNeeded();
  const overviewTop = await top();
  assert.ok(overviewTop > 0);
  await target.click();
  await page.locator('.nt-tabs button').nth(1).click();
  await page.locator('.nt-tabs button').nth(2).click();
  await page.getByRole('button', { name: '← 项目汇总' }).click();
  await target.waitFor();
  assert.equal(await overviewPeriod.inputValue(), earlier.id);
  assert.equal(await overviewPeriod.locator('option:not([value="browse"])').count(), 2);
  await page.waitForFunction((y) => Math.abs(document.querySelector('main').scrollTop - y) < 3, overviewTop);

  // 浏览器后退与页内返回一致。刷新清除临时范围。
  await target.click();
  await page.locator('.nt-tabs button').nth(1).click();
  await page.goBack();
  await target.waitFor();
  assert.equal(await overviewPeriod.inputValue(), earlier.id);
  await page.waitForFunction((y) => Math.abs(document.querySelector('main').scrollTop - y) < 3, overviewTop);
  await page.reload();
  await target.waitFor();
  assert.equal(await overviewPeriod.inputValue(), workspace.periods[1].id);
  assert.equal(await overviewPeriod.locator('option:not([value="browse"])').count(), 3);
  await page.locator('a[href="/weekly-plans"]').first().click();
  await page.locator('.w-project').first().waitFor();
  assert.equal(await period.inputValue(), workspace.periods[1].id);
  assert.equal(await page.getByLabel('筛选项目').inputValue(), 'all');
  await link.nth(6).scrollIntoViewIfNeeded();
  const projectTop = await top();
  await link.nth(6).click();
  await page.getByRole('button', { name: '← 返回周报与周计划' }).click();
  await page.waitForFunction((y) => Math.abs(document.querySelector('main').scrollTop - y) < 3, projectTop);
  assert.ok(projectTop > 0);
  assert.deepEqual(errors, []);
  // 已归档入口保留原列表，即使在详情切换到另一个页签。
  workspace.projects[0].archivedOn = workspace.today;
  await page.goto('http://127.0.0.1:50987/work?view=archived');
  await link.first().click();
  await page.locator('.nt-tabs button').nth(2).click();
  await page.getByRole('button', { name: '← 项目汇总' }).click();
  await link.first().waitFor();
  assert.equal(await page.getByRole('button', { name: '已归档', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(errors, []);
  console.log('周报与项目汇总跨页返回通过');
} finally { await browser.close(); }
