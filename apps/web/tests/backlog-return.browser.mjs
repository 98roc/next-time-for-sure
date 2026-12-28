import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { sortingFixture } from './sorting-fixture.mjs';

// 页面交互仅使用内存夹具，数据库行为由 backlog-return.integration.ts 验证。
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(5000);
  const { workspace, identity, summary, weekly } = sortingFixture();
  const task = workspace.tasks[1], backlogId = crypto.randomUUID();
  task.remark = '原任务备注';
  const notifications = { accountId: identity.id, cursor: '0', page: 1, total: 0, messages: [] };
  const writes = [], errors = [];
  let failConversion = false;
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) => {
    const { pathname } = new URL(route.request().url());
    if (!pathname.startsWith('/api/')) {
      const file = pathname.startsWith('/assets/') ? pathname : '/index.html';
      return route.fulfill({ path: fileURLToPath(new URL('../dist' + file, import.meta.url)) });
    }
    const key = pathname.split('/').pop();
    if (key === 'impact') return route.fulfill({ json: { title: task.title, details: ['解除排期'], blockers: [], confirmation: 'a'.repeat(64) } });
    if (route.request().method() === 'POST') {
      const command = route.request().postDataJSON();
      writes.push(command);
      if (command.action === 'return_to_backlog') {
        workspace.tasks = workspace.tasks.filter((row) => row.id !== task.id);
        workspace.backlog.push({ ...workspace.backlog[0], projectId: task.projectId, id: backlogId, sourceTaskId: task.id, title: task.title, remark: task.remark });
      } else if (command.action === 'convert_backlog') {
        if (failConversion) {
          failConversion = false;
          return route.fulfill({ status: 500, json: { message: '本次转换失败，请重试。' } });
        }
        workspace.backlog = workspace.backlog.filter((row) => row.id !== command.backlogId);
      }
      return route.fulfill({ json: { objectIds: [backlogId] } });
    }
    const json = { me: identity, notifications, workspace, weekly, summary, history: [] }[key];
    return route.fulfill({ status: json ? 200 : 404, json: json ?? {} });
  });

  const base = 'http://127.0.0.1:50987/work';
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const active = page.locator('dialog [data-active="true"]');
  await page.goto(base);
  await page.locator('.v2-project-link').first().waitFor();
  await button('＋ 新增待建任务').first().click();
  await active.getByLabel('事项名称').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.v2-project-link').first().click();
  await button(workspace.tasks[0].title).click();
  assert.equal(await button('退回待建', active).count(), 0);
  await page.keyboard.press('Escape');
  await button(task.title).click();
  await button('退回待建', active).click();
  await button('确认退回待建', active).click();
  await page.locator('dialog').waitFor({ state: 'hidden' });
  assert.equal(writes[0].taskId, task.id);
  // 正式任务与待建列表分开，退回和重新安排均更新当前项目的页签计数。
  const tabs = page.locator('.nt-tabs');
  await tabs.getByText('1', { exact: true }).waitFor();
  assert.equal(await button(task.title).count(), 0);
  assert.equal(await button('转为任务').count(), 0);
  await tabs.getByRole('button', { name: /^待建任务/ }).click();
  const list = page.locator('.nt-table');
  await button(task.title, list).click();
  await button('原任务历史', active).click();
  await active.getByRole('heading', { name: '任务历史' }).waitFor();
  await page.keyboard.press('Escape');
  await button('原任务历史', active).waitFor();
  await page.keyboard.press('Escape');
  await button('转为任务', list).click();
  assert.equal(await active.getByLabel('备注', { exact: true }).inputValue(), task.remark);
  await active.getByLabel('本周期预计投入（人天）1').fill('1');
  await button('转为任务', active).click();
  await page.getByText('暂无待建任务', { exact: true }).waitFor();
  await button('待建任务', tabs).waitFor();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].backlogId, backlogId);
  assert.equal(writes[1].task.remark, task.remark);
  // 只有待建、没有正式任务的项目也可见；从详情和快捷入口安排都使用右栏区间。
  const project = workspace.projects[1], backlog = workspace.backlog[0];
  weekly.summary = weekly.summary.filter((row) => row.projectId !== project.id);
  weekly.taskOrders = weekly.taskOrders.filter((row) => row.projectId !== project.id);
  await page.goto('http://127.0.0.1:50987/weekly-plans');
  const group = page.locator('.w-project').filter({ hasText: project.name });
  const entry = group.locator('.w-open-backlog');
  await entry.waitFor();
  assert.equal(await entry.locator('span').innerText(), '3');
  assert.equal(await group.locator('.w-column').count(), 0);
  assert.equal(await button(backlog.title, group).count(), 0);
  await entry.click();
  await button('＋ 新增待建任务', active).click();
  await active.getByLabel('事项名称').waitFor();
  await page.keyboard.press('Escape');
  await button('转为任务', active).first().click();
  const period = active.getByLabel('日期区间 1', { exact: true });
  assert.equal(await period.inputValue(), weekly.planPeriod.id);
  await page.keyboard.press('Escape');
  await button(backlog.title, active).click();
  await button('转为任务', active).click();
  assert.equal(await period.inputValue(), weekly.planPeriod.id);
  await active.getByLabel('本周期预计投入（人天）1').fill('2');
  await button('转为任务', active).click();
  await page.locator('dialog').waitFor({ state: 'hidden' });
  assert.equal(await entry.locator('span').innerText(), '2');
  assert.equal(writes.at(-1).task.periodId, weekly.planPeriod.id);
  assert.equal(writes.at(-1).backlogId, backlog.id);
  // 快捷转换失败时保留输入；重试成功即使还有待建，也要直接返回原周报。
  await entry.click();
  await button('转为任务', active).first().click();
  const estimate = active.getByLabel('本周期预计投入（人天）1');
  await estimate.fill('3');
  failConversion = true;
  await button('转为任务', active).click();
  await active.locator('.v2-error').first().waitFor();
  assert.equal(await estimate.inputValue(), '3');
  await button('转为任务', active).click();
  await page.locator('dialog').waitFor({ state: 'hidden' });
  assert.equal(await entry.locator('span').innerText(), '1');
  assert.equal(await page.getByLabel('计划区间', { exact: true }).inputValue(), weekly.planPeriod.id);
  await page.getByLabel('筛选项目').selectOption(workspace.projects[0].id);
  assert.equal(await entry.count(), 0);

  project.canCreate = false;
  project.canContribute = false;
  await page.reload();
  await entry.click();
  await button(workspace.backlog[0].title, active).waitFor();
  assert.equal(await button('转为任务', active).count(), 0);
  assert.equal(await button('＋ 新增待建任务', active).count(), 0);
  assert.deepEqual(errors, []);
  console.log('项目待建双向转换、周报待建展示、排期、筛选与权限回归通过。');
} finally { await browser.close(); }
