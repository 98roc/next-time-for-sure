import { verifyProjectLifecycle } from './project-lifecycle.integration.js';
import { verifyTaskPeriods } from './task-period.integration.js';
import { verifyBacklogReturn } from './backlog-return.integration.js';
import { verifyTaskRemarks } from './task-remark.integration.js';
import { verifyPlanningLabels } from './planning-labels.integration.js';
import { verifyPeriodWindow } from './period-window.integration.js';
import { TaskRolloverService } from './task-rollover.service.js';
import { verifySorting } from './sorting.integration.js';
import { verifyEffort } from './effort.integration.js';
import { verifyMilestoneEditor } from './milestone-editor.integration.js';
import { verifyPersonalWork } from './personal-work.integration.js';
import { verifyTaskReminders } from './task-reminder.integration.js';
import { TaskReminderService } from './task-reminder.service.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { z } from 'zod';
import { v2MessagesSchema, v2ImpactSchema, v2MemberImpactSchema, v2TaskHistorySchema, v2WeeklyStateSchema, v2WorkspaceSchema } from '@ntfs/contracts';
import { AppModule } from '../app.module.js';
import { SafeExceptionFilter } from '../safe-exception.filter.js';
import { loadEnvironment } from '../config/environment.js';
import { createDataSource } from '../database/data-source.js';
import { digest } from '../identity/password.js';
import { v2ResultSchema } from './repository-utils.js';
import { shiftDate } from './calendar.js';

/** 真实 HTTP、两个并发用户和 MySQL 回读；仅本机，随机夹具在 finally 中依赖逆序清理。 */
async function smoke(): Promise<void> {
  const environment = loadEnvironment();
  if (environment.DB_HOST !== '127.0.0.1') throw new Error('Local database required');
  const source = createDataSource(environment); await source.initialize();
  const teamId = randomUUID(), projectId = randomUUID(), hiddenProjectId = randomUUID();
  const makeActor = () => ({ id: randomUUID(), token: randomBytes(32).toString('hex'), csrf: randomBytes(32).toString('hex') });
  const leader = makeActor(), lead = makeActor(), developer = makeActor(), manager = makeActor(), outsider = makeActor();
  const actors = [leader, lead, developer, manager, outsider];
  let app: INestApplication | undefined, base = '', stage = 'setup';
  try {
    await source.transaction(async (db) => {
      for (const actor of actors) {
        await db.query('INSERT INTO accounts(id,login_name,display_name,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,?,0,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))', [actor.id, `v2.${actor.id}`, `测试${actor.id.slice(0, 5)}`, 'unusable-test-fixture']);
        await db.query('INSERT INTO login_sessions(token_hash,account_id,csrf_token,created_at,expires_at) VALUES (?,?,?,UTC_TIMESTAMP(3),DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 DAY))', [digest(actor.token), actor.id, actor.csrf]);
      }
      await db.query('INSERT INTO teams(id,name,leader_id,created_at) VALUES (?,?,?,UTC_TIMESTAMP(3))', [teamId, 'V2真实API测试团队', leader.id]);
      for (const actor of actors) await db.query('UPDATE accounts SET team_id=? WHERE id=?', [teamId, actor.id]);
      for (const id of [projectId, hiddenProjectId]) await db.query('INSERT INTO projects(id,team_id,name) VALUES (?,?,?)', [id, teamId, id === projectId ? '可见项目' : '受限项目']);
      for (const [id, roles] of [[lead.id, ['project_lead']], [developer.id, ['developer']], [manager.id, ['project_manager']]]) await db.query('INSERT INTO project_members(project_id,account_id,roles_json) VALUES (?,?,?)', [projectId, id, JSON.stringify(roles)]);
      await db.query('INSERT INTO project_members(project_id,account_id,roles_json) VALUES (?,?,?)', [hiddenProjectId, outsider.id, JSON.stringify(['project_manager', 'project_lead', 'developer'])]);
    });
    app = await NestFactory.create(AppModule, { logger: false }); app.get(TaskRolloverService).onModuleDestroy(); app.get(TaskReminderService).onModuleDestroy(); app.setGlobalPrefix('api/v1'); app.useGlobalFilters(new SafeExceptionFilter()); await app.listen(0, '127.0.0.1'); base = await app.getUrl();

    /** 只在测试内持有 Cookie，不写入文件或输出。 */
    async function call(path: string, actor: typeof leader, body?: unknown, expected = 200) {
      const response = await fetch(`${base}/api/v1/v2/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Origin: base, Cookie: `ntfs_session=${actor.token}`, 'X-CSRF-Token': actor.csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000) });
      const result: unknown = await response.json();
      assert.equal(response.status, expected, `${stage}: ${path}: ${JSON.stringify(result)}`); return result;
    }
    const state = async (actor = leader) => v2WorkspaceSchema.parse(await call('workspace', actor));
    const initial = await state(); const period = initial.periods.find((row) => row.startOn <= initial.today && row.endOn >= initial.today); assert.ok(period);
    const next = initial.periods[initial.periods.indexOf(period) + 1]; assert.ok(next);
    if (process.argv.includes('--task-reminders')) {
      stage = 'task reminders';
      await verifyTaskReminders({ source, lead, developer, manager, outsider, projectId, periodId: period.id, call, state });
      return;
    }
    if (process.argv.includes('--planning-labels')) {
      stage = 'planning labels';
      await verifyPlanningLabels({ source, lead, developer, manager, outsider, projectId, periodId: period.id, nextPeriodId: next.id, call, state });
      return;
    }
    if (process.argv.includes('--project-lifecycle')) {
      stage = 'project lifecycle';
      await verifyProjectLifecycle({ source, leader, lead, developer, projectId, periodId: period.id, nextPeriodId: next.id, call, state });
      return;
    }
    if (process.argv.includes('--backlog-return')) {
      stage = 'backlog return';
      await verifyBacklogReturn({ source, lead, developer, manager, outsider, projectId, periodId: period.id, nextPeriodId: next.id, call, state });
      return;
    }
    if (process.argv.includes('--task-remark')) {
      stage = 'task remarks';
      await verifyTaskRemarks({ source, lead, developer, manager, outsider, projectId, periodId: period.id, nextPeriodId: next.id, call, state });
      return;
    }
    stage = 'team period window';
    await verifyPeriodWindow({ source, leader, lead, developer, teamId, projectId, call, state });
    if (process.argv.includes('--period-window')) return;
    if (process.argv.includes('--milestone-editor')) {
      stage = 'atomic milestone editor';
      await verifyMilestoneEditor({ source, lead, leader, developer, outsider, projectId, periodId: period.id, call, state });
      return;
    }
    const taskInput = { projectId, executorId: developer.id, periodId: period.id, title: '同一任务跨入口', priority: 3, milestoneId: null, plannedDays: 1 };
    const command = { action: 'create_project', operationId: randomUUID(), task: taskInput };
    stage = 'create and idempotence';
    const created = v2ResultSchema.parse(await call('tasks', lead, command)), taskId = created.objectIds[0]; assert.ok(taskId);
    assert.deepEqual(await call('tasks', lead, command), created);
    await call('tasks', lead, { ...command, task: { ...taskInput, title: '不同内容复用键' } }, 409);
    assert.equal((await state(developer)).tasks.filter((task) => task.id === taskId).length, 1);
    assert.equal((await state(manager)).tasks.some((task) => task.id === taskId), true);
    assert.equal((await state(outsider)).tasks.some((task) => task.id === taskId), false);
    await call('tasks', manager, { ...command, operationId: randomUUID() }, 403);
    await call('tasks', developer, { ...command, operationId: randomUUID(), task: { ...taskInput, executorId: lead.id } }, 403);
    stage = 'whole batch rollback';
    const count = (await state()).tasks.length;
    await call('tasks', lead, { action: 'create_batch', operationId: randomUUID(), tasks: [taskInput, { ...taskInput, periodId: randomUUID() }] }, 409);
    assert.equal((await state()).tasks.length, count);
    stage = 'concurrent status';
    const change = { action: 'set_status', taskId, version: 0, status: 'in_progress' };
    const responses = await Promise.all([developer, lead].map((actor) => fetch(`${base}/api/v1/v2/tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, Cookie: `ntfs_session=${actor.token}`, 'X-CSRF-Token': actor.csrf }, body: JSON.stringify({ ...change, operationId: randomUUID() }) })));
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
    const current = (await state()).tasks.find((task) => task.id === taskId); assert.ok(current); assert.equal(current.version, 1);
    const history = v2TaskHistorySchema.parse(await call(`history?taskId=${taskId}`, developer)); assert.equal(history.length, 2); assert.ok([lead.id, developer.id].some((id) => id === history[1]?.actorId));
    await call(`history?taskId=${taskId}`, outsider, undefined, 404);
    stage = 'last arrangement and atomic reschedule';
    const removalIntent = { action: 'remove_arrangement', taskId, version: current.version, periodId: period.id };
    const blocked = v2ImpactSchema.parse(await call('impact', lead, removalIntent)); assert.match(blocked.blockers.join(), /最后一个/);
    await call('tasks', lead, { ...removalIntent, operationId: randomUUID(), confirmation: blocked.confirmation }, 409);
    const moveIntent = { action: 'change_arrangement', taskId, version: current.version, periodId: period.id, targetPeriodId: next.id };
    const move = v2ImpactSchema.parse(await call('impact', lead, moveIntent));
    await call('tasks', lead, { ...moveIntent, operationId: randomUUID(), plannedDays: 1.25, confirmation: move.confirmation });
    const moved = await state(); assert.equal(moved.arrangements.filter((row) => row.taskId === taskId).length, 1); assert.equal(moved.arrangements.find((row) => row.taskId === taskId)?.periodId, next.id);
    stage = 'atomic editor and explicit arrangements';
    const editing = moved.tasks.find((row) => row.id === taskId); assert.ok(editing);
    const detail = { kind: 'project', title: '合并保存后的名称', priority: 2, executorId: developer.id, milestoneId: null };
    await call('edit', developer, { action: 'save_task', operationId: randomUUID(), taskId, version: editing.version, details: detail }, 403);
    const invalidIntent = { action: 'change_arrangement', taskId, version: editing.version, periodId: next.id, targetPeriodId: period.id };
    const editImpact = v2ImpactSchema.parse(await call('impact', lead, invalidIntent));
    await call('edit', lead, { action: 'save_task', operationId: randomUUID(), taskId, version: editing.version, details: detail, arrangement: { periodId: next.id, targetPeriodId: period.id, plannedDays: 0, confirmation: '0'.repeat(64) } }, 409);
    assert.equal((await state()).tasks.find((row) => row.id === taskId)?.title, editing.title);
    const editCommand = { action: 'save_task', operationId: randomUUID(), taskId, version: editing.version, details: detail, arrangement: { periodId: next.id, targetPeriodId: period.id, plannedDays: 0, confirmation: editImpact.confirmation } };
    await call('edit', lead, editCommand); await call('edit', lead, editCommand);
    const edited = await state(); assert.equal(edited.tasks.find((row) => row.id === taskId)?.title, detail.title); assert.equal(edited.arrangements.find((row) => row.taskId === taskId)?.plannedDays, 0);
    const editedTask = edited.tasks.find((row) => row.id === taskId); assert.ok(editedTask);
    const secondResult = v2ResultSchema.parse(await call('tasks', lead, { ...command, operationId: randomUUID(), task: { ...taskInput, title: '明确追加周期安排' } }));
    const secondId = secondResult.objectIds[0]; assert.ok(secondId);
    await call('add-existing', lead, { action: 'add_existing', operationId: randomUUID(), periodId: next.id, tasks: [{ taskId, version: editedTask.version }] }, 404);
    await call('tasks', lead, { action: 'add_arrangement', operationId: randomUUID(), taskId, version: editedTask.version, periodId: next.id, plannedDays: 1 });
    await call('tasks', lead, { action: 'add_arrangement', operationId: randomUUID(), taskId: secondId, version: 0, periodId: next.id, plannedDays: 0 });
    const selectedState = await state(); assert.equal(selectedState.arrangements.filter((row) => [taskId, secondId].includes(row.taskId) && row.periodId === next.id && row.plannedDays !== null).length, 2);
    const futureSummary = z.array(z.object({ taskId: z.string() })).parse(await call(`summary?periodId=${next.id}`, lead)); assert.ok(futureSummary.some((row) => row.taskId === secondId));
    stage = 'filtered shared order preserves other people';
    const thirdTask = v2ResultSchema.parse(await call('tasks', lead, { ...command, operationId: randomUUID(), task: { ...taskInput, executorId: lead.id, periodId: next.id, title: '排序中保留其他人员' } }));
    const orderBefore = v2WeeklyStateSchema.parse(await call(`weekly?summaryPeriodId=${period.id}&planPeriodId=${next.id}`, lead)).taskOrders.find((row) => row.projectId === projectId && row.periodId === next.id); assert.ok(orderBefore);
    const ownOrder = orderBefore.ids.filter((id) => id === taskId || id === secondId).reverse();
    const orderCommand = { action: 'reorder_tasks', operationId: randomUUID(), projectId, periodId: next.id, view: 'plan', executorId: developer.id, version: orderBefore.version, taskIds: ownOrder };
    await call('planning', lead, orderCommand);
    const orderAfter = v2WeeklyStateSchema.parse(await call(`weekly?summaryPeriodId=${period.id}&planPeriodId=${next.id}`, lead)).taskOrders.find((row) => row.projectId === projectId && row.periodId === next.id); assert.ok(orderAfter);
    assert.deepEqual(orderAfter.ids.filter((id) => id === taskId || id === secondId), ownOrder);
    assert.equal(orderAfter.ids.indexOf(thirdTask.objectIds[0] ?? ''), orderBefore.ids.indexOf(thirdTask.objectIds[0] ?? ''));
    await call('planning', lead, { ...orderCommand, operationId: randomUUID() }, 409);
    stage = 'natural week is independent from planning boundaries';
    const boundaryVersion = (await state()).teamVersion;
    const boundary = { action: 'change_periods', version: boundaryVersion, periods: [{ periodId: period.id, version: period.version, startOn: period.startOn, endOn: shiftDate(period.endOn, 1) }, { periodId: next.id, version: next.version, startOn: shiftDate(next.startOn, 1), endOn: next.endOn }] };
    const boundaryImpact = v2ImpactSchema.parse(await call('impact', leader, boundary));
    await call('planning', leader, { ...boundary, operationId: randomUUID(), confirmation: boundaryImpact.confirmation });
    assert.equal((await state()).naturalWeekStart, initial.naturalWeekStart);
    stage = 'private isolation';
    const privateResult = v2ResultSchema.parse(await call('tasks', developer, { action: 'create_private', operationId: randomUUID(), task: { title: '不可向管理者展示的私人内容' } }));
    assert.equal((await state()).tasks.some((task) => task.id === privateResult.objectIds[0]), false);
    await call(`history?taskId=${privateResult.objectIds[0]}`, leader, undefined, 404);
    stage = 'milestone and operator audit';
    const milestoneResult = v2ResultSchema.parse(await call('projects', lead, { action: 'create_milestone', operationId: randomUUID(), projectId, title: '阶段验收', expectedOn: null }));
    const milestoneId = milestoneResult.objectIds[0]; assert.ok(milestoneId);
    const createdMilestone = (await state(lead)).milestones.find((row) => row.id === milestoneId);
    const milestoneCreation = z.array(z.object({ createdAt: z.string() })).parse(await source.query("SELECT CONCAT(DATE_FORMAT(created_at,'%Y-%m-%dT%H:%i:%s.'),LEFT(DATE_FORMAT(created_at,'%f'),3),'Z') AS createdAt FROM v2_milestones WHERE id=?", [milestoneId]));
    assert.ok(createdMilestone?.createdAt);
    assert.equal(Object.hasOwn(createdMilestone, 'ownerId'), false);
    const legacyOwners = z.array(z.object({ ownerId: z.string().nullable() })).parse(await source.query('SELECT owner_id AS ownerId FROM v2_milestones WHERE id=?', [milestoneId]));
    assert.equal(legacyOwners[0]?.ownerId, null);
    // 旧归属仅留档：不再阻止无未完成任务的成员移出，项目角色仍须保留。
    await source.query('UPDATE v2_milestones SET owner_id=? WHERE id=?', [manager.id, milestoneId]);
    const membership = (await state()).projects.find((row) => row.id === projectId); assert.ok(membership);
    const removal = v2MemberImpactSchema.parse(await call('members-impact', leader, { projectId, version: membership.version, members: membership.members.filter((row) => row.accountId !== manager.id).map((row) => row.accountId === lead.id ? { ...row, roles: ['project_lead', 'project_manager'] } : row) }));
    assert.deepEqual(removal.blockers, []);

    assert.equal(createdMilestone.createdAt, milestoneCreation[0]?.createdAt, '里程碑创建时间按数据库原值返回，支持下拉框同日排序');
    await call('impact', leader, { action: 'complete_milestone', milestoneId, version: 0 }, 403);
    const finishIntent = { action: 'complete_milestone', milestoneId, version: 0 };
    const finish = v2ImpactSchema.parse(await call('impact', lead, finishIntent));
    await call('projects', lead, { ...finishIntent, operationId: randomUUID(), confirmation: finish.confirmation });
    await call('tasks', lead, { action: 'create_project', operationId: randomUUID(), task: { ...taskInput, milestoneId } }, 409);
    const audit = z.array(z.object({ count: z.coerce.number() })).parse(await source.query('SELECT COUNT(*) AS count FROM v2_object_events WHERE object_id=?', [milestoneId])); assert.equal(audit[0]?.count, 2);
    stage = 'milestone unlink confirmation cannot be bypassed by edit';
    const linkedTask = (await state()).tasks.find((row) => row.id === secondId); assert.ok(linkedTask);
    await call('edit', lead, { action: 'save_task', operationId: randomUUID(), taskId: secondId, version: linkedTask.version, status: 'completed', completion: { actualDays: 1.25, aiContribution: 'high' }, details: { ...detail, title: linkedTask.title, milestoneId } });
    const unlinkVersion = linkedTask.version + 1;
    const unlinkEdit = { action: 'save_task', operationId: randomUUID(), taskId: secondId, version: unlinkVersion, details: { ...detail, title: linkedTask.title } };
    await call('edit', lead, unlinkEdit, 409);
    await call('tasks', lead, { action: 'update_project', operationId: randomUUID(), taskId: secondId, version: unlinkVersion, title: linkedTask.title, priority: 2, executorId: developer.id, milestoneId: null }, 409);
    const unlinkPreview = v2ImpactSchema.parse(await call('impact', lead, { action: 'unlink_milestone', taskId: secondId, version: unlinkVersion }));
    await call('edit', lead, { ...unlinkEdit, milestoneConfirmation: unlinkPreview.confirmation });
    assert.equal((await state()).tasks.find((row) => row.id === secondId)?.milestoneId, null);
    stage = 'atomic milestone editor';
    await verifyMilestoneEditor({ source, lead, leader, developer, outsider, projectId, periodId: period.id, call, state });
    stage = 'effort and completion';
    await verifyEffort({ source, lead, manager, developer, periodId: period.id, nextId: next.id, projectId, call, state });
    stage = 'rescheduled not-started summary';
    for (const mode of ['never_started', 'reset_first', 'move_first']) {
      const id = v2ResultSchema.parse(await call('tasks', lead, { ...command, operationId: randomUUID(), task: { ...taskInput, title: `总结改期验收 ${mode}` } })).objectIds[0]; assert.ok(id);
      const currentTask = async () => { const task = (await state()).tasks.find((row) => row.id === id); assert.ok(task); return task; };
      const setStatus = async (status: 'not_started' | 'in_progress') => call('edit', developer, { action: 'save_task', operationId: randomUUID(), taskId: id, version: (await currentTask()).version, status });
      const summaryContains = async (expected: boolean) => {
        const summary = z.array(z.object({ taskId: z.string() })).parse(await call(`summary?periodId=${period.id}`, lead));
        assert.equal(summary.some((row) => row.taskId === id), expected, mode);
        const weekly = v2WeeklyStateSchema.parse(await call(`weekly?summaryPeriodId=${period.id}&planPeriodId=${next.id}`, lead));
        assert.equal(weekly.summary.some((row) => row.taskId === id), expected, mode);
        assert.equal(weekly.taskOrders.find((row) => row.projectId === projectId && row.periodId === period.id)?.ids.includes(id), expected, mode);
      };
      await summaryContains(true);
      if (mode !== 'never_started') await setStatus('in_progress');
      if (mode === 'reset_first') await setStatus('not_started');
      const version = (await currentTask()).version;
      const arrangements = [{ periodId: next.id, plannedDays: 1 }];
      const impact = v2ImpactSchema.parse(await call('impact', lead, { action: 'save_arrangements', taskId: id, version, arrangements }));
      await call('edit', lead, { action: 'save_task', operationId: randomUUID(), taskId: id, version, arrangements, arrangementConfirmation: impact.confirmation });
      if (mode === 'move_first') { await summaryContains(false); await setStatus('not_started'); }
      await summaryContains(false);
      const stored = z.array(z.object({ periodId: z.string() })).parse(await source.query('SELECT period_id AS periodId FROM v2_arrangements WHERE task_id=?', [id]));
      assert.deepEqual(stored.map((row) => row.periodId), [next.id]);
      const history = v2TaskHistorySchema.parse(await call(`history?taskId=${id}`, lead));
      assert.equal(history.some((row) => row.snapshot.status === 'in_progress'), mode !== 'never_started');
      await call('tasks', lead, { action: 'add_arrangement', operationId: randomUUID(), periodId: period.id, taskId: id, version: (await currentTask()).version, plannedDays: 1 });
      await summaryContains(true);
    }
    stage = 'deleted tasks disappear from current summary and generated text';
    for (const status of ['not_started', 'in_progress', 'completed'] as const) {
      const title = `周报删除验收 ${status}`;
      const id = v2ResultSchema.parse(await call('tasks', lead, { ...command, operationId: randomUUID(), task: { ...taskInput, title } })).objectIds[0]; assert.ok(id);
      if (status !== 'not_started') await call('edit', lead, { action: 'save_task', operationId: randomUUID(), taskId: id, version: 0, status, ...(status === 'completed' ? { completion: { actualDays: 1, aiContribution: 'none' } } : {}) });
      const task = (await state()).tasks.find((row) => row.id === id); assert.ok(task);
      const readWeek = async (): Promise<z.infer<typeof v2WeeklyStateSchema>> => v2WeeklyStateSchema.parse(await call(`weekly?summaryPeriodId=${period.id}&planPeriodId=${next.id}`, lead));
      assert.equal((await readWeek()).summary.some((row) => row.taskId === id), true);
      const intent = { action: 'delete_task', taskId: id, version: task.version };
      const impact = v2ImpactSchema.parse(await call('impact', lead, { ...intent, action: 'delete_task' }));
      await call('tasks', lead, { ...intent, action: 'delete', operationId: randomUUID(), confirmation: impact.confirmation });
      const week = await readWeek();
      assert.equal(week.summary.some((row) => row.taskId === id), false);
      assert.equal(week.taskOrders.some((row) => row.ids.includes(id)), false);
      assert.equal(week.generatedText.includes(title), false);
      assert.equal((await state()).tasks.some((row) => row.id === id), false);
      const history = v2TaskHistorySchema.parse(await call(`history?taskId=${id}`, lead));
      assert.equal(history.at(-1)?.action, 'deleted');
      const stored = z.array(z.object({ deleted: z.coerce.number(), arrangements: z.coerce.number() })).parse(await source.query('SELECT deleted_at IS NOT NULL AS deleted,(SELECT COUNT(*) FROM v2_arrangements WHERE task_id=?) AS arrangements FROM v2_tasks WHERE id=?', [id, id]));
      assert.deepEqual(stored, [{ deleted: 1, arrangements: 0 }]);
    }
    stage = 'team roles and member removal';
    const project = (await state()).projects.find((row) => row.id === projectId); assert.ok(project);
    const withoutDeveloper = { projectId, version: project.version, members: project.members.filter((row) => row.accountId !== developer.id) };
    const blockedMember = v2MemberImpactSchema.parse(await call('members-impact', leader, withoutDeveloper)); assert.ok(blockedMember.blockers.some((row) => row.kind === 'task' && row.id === taskId));
    await call('team', leader, { ...withoutDeveloper, action: 'update_project', name: project.name, operationId: randomUUID() }, 409);
    await call('members-impact', lead, withoutDeveloper, 403);
    const multiple = { projectId, version: project.version, members: project.members.map((row) => row.accountId === developer.id ? { ...row, roles: ['project_lead', 'developer'] } : row) };
    await call('team', leader, { ...multiple, action: 'update_project', name: project.name, operationId: randomUUID() });
    assert.equal((await state()).projects.find((row) => row.id === projectId)?.members.filter((row) => row.roles.includes('project_lead')).length, 2);
    await call('team', leader, { ...multiple, action: 'update_project', name: project.name, operationId: randomUUID() }, 409);
    const noRoles = v2MemberImpactSchema.parse(await call('members-impact', leader, { ...multiple, version: project.version + 1, members: [{ accountId: developer.id, roles: ['developer'] }] })); assert.equal(noRoles.blockers.filter((row) => row.kind === 'role').length, 2);
    stage = 'team messages permissions, validation and concurrency';
    const messagesCommand = { action: 'set_messages', operationId: randomUUID(), version: (await state()).teamVersion, messages: [' 今天顺利。 ', '慢慢来，也是在前进。', '  '] };
    await call('team', developer, messagesCommand, 403);
    await call('team', lead, messagesCommand, 403);
    await call('team', leader, { ...messagesCommand, messages: Array.from({ length: 51 }, () => '超限') }, 400);
    await call('team', leader, { ...messagesCommand, messages: ['字'.repeat(501)] }, 400);
    await call('team', leader, messagesCommand);
    await call('team', leader, messagesCommand);
    assert.deepEqual((await state(developer)).teamMessages, ['今天顺利。', '慢慢来，也是在前进。']);
    const storedMessages = z.array(z.object({ messages: z.string(), version: z.number() })).parse(await source.query('SELECT CAST(messages_json AS CHAR) AS messages,version FROM v2_team_settings WHERE team_id=?', [teamId]))[0];
    assert.ok(storedMessages); assert.deepEqual(JSON.parse(storedMessages.messages), ['今天顺利。', '慢慢来，也是在前进。']); assert.equal(storedMessages.version, messagesCommand.version + 1);
    await call('team', leader, { ...messagesCommand, operationId: randomUUID(), messages: ['旧版本不能覆盖'] }, 409);
    const concurrentMessages = await Promise.all(['新标语甲', '新标语乙'].map((message) => fetch(`${base}/api/v1/v2/team`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, Cookie: `ntfs_session=${leader.token}`, 'X-CSRF-Token': leader.csrf }, body: JSON.stringify({ action: 'set_messages', operationId: randomUUID(), version: storedMessages.version, messages: [message] }) })));
    assert.deepEqual(concurrentMessages.map((response) => response.status).sort(), [200, 409]);
    await call('team', leader, { action: 'set_messages', operationId: randomUUID(), version: (await state()).teamVersion, messages: [' \n\t '] }); assert.deepEqual((await state()).teamMessages, []);
    stage = 'deleted backlog cannot revive';
    const backlog = v2ResultSchema.parse(await call('projects', manager, { action: 'create_backlog', operationId: randomUUID(), projectId, title: '待建删除回归', priority: 3 }));
    const backlogId = backlog.objectIds[0]; assert.ok(backlogId);
    const deleteBacklog = { action: 'delete_backlog', backlogId, version: 0 };
    const deletion = v2ImpactSchema.parse(await call('impact', manager, deleteBacklog));
    const deleteCommand = { ...deleteBacklog, operationId: randomUUID(), confirmation: deletion.confirmation };
    await call('projects', manager, deleteCommand); await call('projects', manager, deleteCommand);
    await call('projects', manager, { action: 'edit_backlog', operationId: randomUUID(), backlogId, version: 1, title: '不能复活', priority: 1 }, 409);
    stage = 'shared text permissions and conflicts';
    const weeklyPath = `weekly?summaryPeriodId=${period.id}&planPeriodId=${next.id}`;
    const weekly = v2WeeklyStateSchema.parse(await call(weeklyPath, leader));
    const save = { action: 'save', operationId: randomUUID(), summaryPeriodId: period.id, planPeriodId: next.id, version: 0, sourceHash: weekly.currentSourceHash, body: '团队手工稿含受限项目内容' };
    await call('report', leader, save); await call('report', leader, { ...save, operationId: randomUUID() }, 409); await call('report', developer, { ...save, operationId: randomUUID() }, 403);
    const restricted = v2WeeklyStateSchema.parse(await call(weeklyPath, developer)); assert.equal(restricted.canEditText, false); assert.doesNotMatch(restricted.text.body, /团队手工稿|受限项目/);
    const latest = (await state()).tasks.find((task) => task.id === taskId); assert.ok(latest);
    await call('tasks', lead, { action: 'set_status', operationId: randomUUID(), taskId, version: latest.version, status: 'completed', completion: { actualDays: 1.25, aiContribution: 'high' } });
    const stale = v2WeeklyStateSchema.parse(await call(weeklyPath, leader)); assert.equal(stale.text.stale, true); assert.equal(stale.text.body, save.body);
    await call('report', leader, { ...save, action: 'regenerate', operationId: randomUUID(), version: 1 }, 409);
    stage = 'private subtasks, daily report and preferences';
    await verifyPersonalWork({ source, leader, lead, developer, manager, projectId, hiddenProjectId, teamId, periodId: period.id, call, state });
    stage = 'sorting defaults, manual and reset';
    await verifySorting({ source, leader, lead, manager, developer, projectId, hiddenProjectId, teamId, periodId: period.id, nextId: next.id, call, state });
    stage = 'messages batching, deduplication, offline baseline, history and expiry';
    const beforeMessages = v2MessagesSchema.parse(await call('notifications', developer));
    const baseline = v2MessagesSchema.parse(await call('notifications?after=start', developer));
    assert.equal(baseline.messages.length, 0);
    await source.query('UPDATE project_members SET roles_json=? WHERE project_id=? AND account_id=?', [JSON.stringify(['developer', 'project_lead']), projectId, developer.id]);
    const messageBatch = { action: 'create_batch', operationId: randomUUID(), tasks: [1, 2].map((index) => ({ projectId, executorId: developer.id, periodId: period.id, title: `消息批量验收${index}`, priority: 3, milestoneId: null, plannedDays: 1 })) };
    const batchResult = v2ResultSchema.parse(await call('tasks', lead, messageBatch));
    await call('tasks', lead, messageBatch);
    const afterMessages = v2MessagesSchema.parse(await call('notifications', developer));
    assert.equal(afterMessages.total, beforeMessages.total + 1);
    assert.equal(afterMessages.messages[0]?.items.length, 2);
    assert.equal(afterMessages.messages[0]?.items[0]?.reasons.length, 2, '分配与计划外对同一接收人合并');
    assert.ok(afterMessages.messages[0]?.items.every((item) => batchResult.objectIds.includes(item.taskId)));
    const incremental = v2MessagesSchema.parse(await call(`notifications?after=${baseline.cursor}`, developer));
    assert.equal(incremental.messages.length, 1);
    assert.equal(v2MessagesSchema.parse(await call('notifications', outsider)).total, 0);
    const backlogResult = v2ResultSchema.parse(await call('projects', lead, { action: 'create_backlog', operationId: randomUUID(), projectId, title: '消息待建转换验收', priority: 3 }));
    const conversion = v2ResultSchema.parse(await call('projects', lead, { action: 'convert_backlog', operationId: randomUUID(), backlogId: backlogResult.objectIds[0], version: 0, task: { ...messageBatch.tasks[0], title: '消息待建转换验收' } }));
    const conversionMessages = v2MessagesSchema.parse(await call('notifications', developer));
    assert.equal(conversionMessages.messages[0]?.items[0]?.reasons.length, 1);
    assert.doesNotMatch(conversionMessages.messages[0]?.items[0]?.reasons.join('') ?? '', /计划外/u);
    const conversionHistory = v2TaskHistorySchema.parse(await call(`history?taskId=${conversion.objectIds[0]}`, developer));
    assert.equal(conversionHistory[0]?.fromBacklog, true);
    const completedCategory = (await state(lead)).categories.find((row) => row.status === 'completed' && row.isDefault);
    assert.ok(completedCategory);
    await call('tasks', lead, { action: 'create_project', operationId: randomUUID(), categoryId: completedCategory.id, task: { ...messageBatch.tasks[0], executorId: lead.id, title: '负责人直接记录已完成工作', completion: { actualDays: 0, aiContribution: 'none' } } });
    const ownCompletion = v2MessagesSchema.parse(await call('notifications', developer)).messages[0];
    assert.match(ownCompletion?.items[0]?.reasons.join('') ?? '', /完成/u);
    const completeId = batchResult.objectIds[0]; assert.ok(completeId);
    const leadBefore = v2MessagesSchema.parse(await call('notifications', lead));
    const completeCommand = { action: 'set_status', operationId: randomUUID(), taskId: completeId, version: 0, status: 'completed', completion: { actualDays: 1.25, aiContribution: 'high' } };
    await call('tasks', developer, completeCommand);
    await call('tasks', developer, completeCommand);
    const completedMessages = v2MessagesSchema.parse(await call('notifications', lead));
    assert.equal(completedMessages.total, leadBefore.total + 1);
    assert.match(completedMessages.messages[0]?.items[0]?.reasons.join('') ?? '', /完成/u);
    for (let index = 0; index < 11; index++) await source.query('INSERT INTO v2_notifications(operation_id,account_id,items_json,created_at) VALUES (?,?,?,UTC_TIMESTAMP(3))', [randomUUID(), developer.id, JSON.stringify(afterMessages.messages[0]?.items)]);
    assert.equal(v2MessagesSchema.parse(await call('notifications?page=1', developer)).messages.length, 10);
    assert.ok(v2MessagesSchema.parse(await call('notifications?page=2', developer)).messages.length > 0);
    await source.query('UPDATE v2_notifications SET created_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 8 DAY) WHERE account_id=?', [developer.id]);
    assert.equal(v2MessagesSchema.parse(await call('notifications', developer)).total, 0);
    const remainingMessages = z.array(z.object({ count: z.coerce.number() })).parse(await source.query('SELECT COUNT(*) AS count FROM v2_notifications WHERE account_id=?', [developer.id]));
    assert.equal(remainingMessages[0]?.count, 0);
    stage = 'task periods and completion time';
    await verifyTaskPeriods({ source, lead, developer, manager, projectId, call, state });
    stage = 'revocation before idempotence';
    await source.query('DELETE FROM project_members WHERE project_id=? AND account_id=?', [projectId, lead.id]);
    assert.equal(v2MessagesSchema.parse(await call('notifications', lead)).total, 0);
    await call('tasks', lead, command, 403);
    console.log('V2 API smoke passed: shared task, strict permissions, atomic batch, concurrent conflict, real history, last arrangement, private isolation, milestone audit, protected shared text and immediate revocation.');
  } catch (error) {
    console.error(`V2 API smoke failed at ${stage}.`);
    throw error;
  } finally {
    await app?.close();
    await source.transaction(async (db) => {
      const taskRows = z.array(z.object({ id: z.string() })).parse(await db.query(`SELECT id FROM v2_tasks WHERE team_id=? OR executor_id IN (${actors.map(() => '?').join(',')})`, [teamId, ...actors.map((actor) => actor.id)]));
      for (const { id } of taskRows) {
        await db.query('DELETE FROM v2_personal_subtask_events WHERE task_id=?', [id]); await db.query('DELETE FROM v2_personal_subtasks WHERE task_id=?', [id]);
        await db.query('DELETE FROM v2_task_events WHERE task_id=?', [id]); await db.query('DELETE FROM v2_arrangement_history WHERE task_id=?', [id]); await db.query('DELETE FROM v2_arrangements WHERE task_id=?', [id]); await db.query('DELETE FROM v2_placements WHERE task_id=?', [id]);
      }
      await db.query('DELETE FROM v2_backlog WHERE project_id IN (?,?)', [projectId, hiddenProjectId]);
      for (const { id } of taskRows) await db.query('DELETE FROM v2_tasks WHERE id=?', [id]);
      for (const actor of actors) {
        await db.query('DELETE FROM v2_daily_reports WHERE owner_id=?', [actor.id]); await db.query('DELETE FROM v2_personal_preferences WHERE owner_id=?', [actor.id]);
        await db.query('DELETE FROM v2_notifications WHERE account_id=?', [actor.id]); await db.query('DELETE FROM v2_operations WHERE actor_id=?', [actor.id]); await db.query('DELETE FROM v2_categories WHERE owner_id=?', [actor.id]); await db.query('DELETE FROM v2_personal_views WHERE owner_id=?', [actor.id]); await db.query('DELETE FROM login_sessions WHERE account_id=?', [actor.id]); await db.query('DELETE FROM audit_events WHERE actor_id=?', [actor.id]);
      }
      for (const table of ['v2_report_texts', 'v2_view_orders', 'v2_shared_orders', 'v2_object_events', 'v2_periods', 'v2_team_settings']) await db.query(`DELETE FROM ${table} WHERE team_id=?`, [teamId]);
      await db.query('DELETE FROM v2_milestones WHERE project_id IN (?,?)', [projectId, hiddenProjectId]); await db.query('DELETE FROM project_members WHERE project_id IN (?,?)', [projectId, hiddenProjectId]); await db.query('DELETE FROM projects WHERE id IN (?,?)', [projectId, hiddenProjectId]);
      await db.query('UPDATE accounts SET team_id=NULL WHERE team_id=?', [teamId]); await db.query('DELETE FROM teams WHERE id=?', [teamId]);
      for (const actor of actors) await db.query('DELETE FROM accounts WHERE id=?', [actor.id]);
    });
    const remaining = z.array(z.object({ count: z.coerce.number() })).parse(await source.query('SELECT COUNT(*) AS count FROM teams WHERE id=?', [teamId])); assert.equal(remaining[0]?.count, 0);
    await source.destroy(); console.log('V2 API fixture and listener cleanup verified.');
  }
}

void smoke().catch((error: unknown) => { if (error instanceof assert.AssertionError) console.error(error.message); else console.error('V2 API verification failed; sensitive diagnostics suppressed.'); process.exitCode = 1; });
