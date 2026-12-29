import assert from 'node:assert/strict';
import { app, BrowserWindow, Notification, session } from 'electron';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import manifest from '../package.json' with { type: 'json' };
import { siteStorage } from '../dist/config.js';

let stage = 'input';
/** 真正 Electron 进程运行现有主入口；隔离用户目录与会话，凭据仅从父进程环境读取后删除。 */
async function main() {
  const fixture = JSON.parse(process.env.NTFS_RUNTIME_FIXTURE);
  delete process.env.NTFS_RUNTIME_FIXTURE;
  stage = 'configuration';
  app.setPath('userData', fixture.directory);
  process.env.DESKTOP_WEB_URL = fixture.url; process.env.DESKTOP_UPDATE_URL = '';
  await app.whenReady();
  stage = 'cookies';
  const business = session.fromPartition(siteStorage(fixture.url).partition);
  await business.cookies.set({ url: fixture.url, name: 'ntfs_session', value: fixture.token, httpOnly: true, sameSite: 'lax' });
  const shown = [];
  const originalShow = Notification.prototype.show;
  Notification.prototype.show = function () { shown.push(this); return originalShow.call(this); };
  app.on('browser-window-created', (_event, window) => window.hide());

  // 在调用系统接口前拦住正式标识，避免回归失败时 Electron 抢占已安装应用的任务栏图标。
  const setAppId = app.setAppUserModelId;
  const appIds = [];
  app.setAppUserModelId = function (id) {
    appIds.push(id);
    if (id !== manifest.build.appId) setAppId.call(this, id);
  };
  await import('../dist/main.js');
  stage = 'main-window';
  let window;
  for (let attempt = 0; attempt < 100; attempt++) {
    window = BrowserWindow.getAllWindows()[0];
    if (window?.webContents.getURL().startsWith(fixture.url) && !window.webContents.isLoading()) break;
    await delay(200);
  }
  assert.ok(window);
  stage = 'desktop-app-id';
  app.setAppUserModelId = setAppId;
  assert.ok(!appIds.includes(manifest.build.appId), '开发和测试进程不得注册正式客户端的应用标识');
  stage = 'security';
  const preferences = window.webContents.getLastWebPreferences();
  assert.equal(preferences.contextIsolation, true); assert.equal(preferences.nodeIntegration, false); assert.equal(preferences.sandbox, true);
  // 窄侧栏以图标呈现入口，等待实际任务看板及当前路由，不依赖导航文字是否展开。
  const boardReady = () => window.webContents.executeJavaScript(`Boolean(document.querySelector('main[aria-label="我的工作"] .mw-board') && document.querySelector('nav a[aria-label="我的工作"][aria-current="page"]'))`);
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await boardReady()) break;
    await delay(200);
  }
  assert.equal(await boardReady(), true);
  assert.equal(window.getTitle(), '下次一定');
  assert.equal(await window.webContents.executeJavaScript('typeof require'), 'undefined');
  stage = 'renderer-write';
  const result = await window.webContents.executeJavaScript(`(async () => {
    const request = async (path, body) => {
      const response = await fetch('/api/v1/' + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': ${JSON.stringify(fixture.csrf)} }, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (!response.ok) throw new Error('HTTP_' + response.status);
      return response.json();
    };
    const workspace = await request('v2/workspace');
    const task = workspace.tasks.find(row => row.title === 'Electron 隔离验收');
    if (!task) throw new Error('TASK_MISSING');
    await request('v2/tasks', { action: 'set_status', operationId: crypto.randomUUID(), taskId: task.id, version: task.version, status: 'in_progress' });
    const updated = await request('v2/workspace');
    return { status: updated.tasks.find(row => row.id === task.id).status, taskId: task.id };
  })()`);
  assert.equal(result.status, 'in_progress');
  stage = 'notifications';
  await delay(6000);
  assert.equal(shown.length, 0, 'Startup must not replay the preexisting assignment');
  const create = async (title) => {
    const response = await fetch(fixture.url + '/api/v1/v2/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: fixture.url, Cookie: fixture.leaderCookie, 'X-CSRF-Token': fixture.leaderCsrf }, body: JSON.stringify({ action: 'create_project', operationId: randomUUID(), task: { projectId: fixture.projectId, executorId: fixture.executorId, periodId: fixture.periodId, title, priority: 3, milestoneId: null, plannedDays: 1 } }) });
    assert.equal(response.status, 200);
  };
  await create('Electron 在线系统消息验收');
  for (let attempt = 0; attempt < 60 && shown.length === 0; attempt++) await delay(200);
  assert.equal(shown.length, 1);
  shown[0].emit('click');
  for (let attempt = 0; attempt < 60; attempt++) {
    if (!window.webContents.isLoading() && await window.webContents.executeJavaScript('document.body.innerText.includes("Electron 在线系统消息验收") && !!document.querySelector("dialog[open]")')) break;
    await delay(200);
  }
  assert.equal(await window.webContents.executeJavaScript('!!document.querySelector("dialog[open]")'), true);
  await business.cookies.remove(fixture.url, 'ntfs_session');
  await delay(5500);
  await create('Electron 离线保留列表验收');
  await business.cookies.set({ url: fixture.url, name: 'ntfs_session', value: fixture.token, httpOnly: true, sameSite: 'lax' });
  await delay(6500);
  assert.equal(shown.length, 1, 'Reconnect must not replay offline messages');
  for (const notification of shown) notification.close();
  Notification.prototype.show = originalShow;
  stage = 'lifecycle';
  const isolated = session.fromPartition(`persist:other-${Date.now()}`);
  assert.equal((await isolated.cookies.get({ name: 'ntfs_session' })).length, 0);
  window.close(); await delay(100); assert.equal(window.isDestroyed(), false); assert.equal(window.isVisible(), false);
  console.log('ELECTRON_RUNTIME_PASS notifications-native-call-click-and-offline-baseline');
  app.quit();
}

void main().catch(error => { console.error(`ELECTRON_RUNTIME_FAILED stage=${stage} type=${error.name}`); app.exit(1); });
