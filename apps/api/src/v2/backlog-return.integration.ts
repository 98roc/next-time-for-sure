import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { z } from 'zod';
import { v2ImpactSchema, v2TaskHistorySchema, type V2Workspace } from '@ntfs/contracts';
import { v2ResultSchema } from './repository-utils.js';

type Actor = { id: ReturnType<typeof randomUUID>; token: string; csrf: string };
type Harness = { source: DataSource; lead: Actor; developer: Actor; manager: Actor; outsider: Actor; projectId: string; periodId: string; nextPeriodId: string; call: (path: string, actor: Actor, body?: unknown, expected?: number) => Promise<unknown>; state: (actor?: Actor) => Promise<V2Workspace> };

/** 本机真实 HTTP 退回、重新安排和权限回归，随机项目由 API 夹具统一清理。 */
export async function verifyBacklogReturn({ source, lead, developer, manager, outsider, projectId, periodId, nextPeriodId, call, state }: Harness) {
  const resultId = (result: unknown) => {
    const id = v2ResultSchema.parse(result).objectIds[0];
    assert.ok(id);
    return id;
  };
  const milestoneId = resultId(await call('projects', lead, { action: 'create_milestone', operationId: randomUUID(), projectId, title: '试验目标', expectedOn: null }));
  const input = { projectId, title: '退回待建验收', priority: 2, executorId: developer.id, periodId, plannedDays: 2 };
  const reminder = { mode: 'once', on: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10), time: '10:00' };
  const taskId = resultId(await call('tasks', developer, { action: 'create_project', operationId: randomUUID(),
    task: { ...input, remark: '保留原备注', milestoneId, reminder, additionalArrangements: [{ periodId: nextPeriodId, plannedDays: 1 }] } }));
  const intent = { action: 'return_to_backlog', taskId, version: 0 };
  const command = { ...intent, operationId: randomUUID(), confirmation: v2ImpactSchema.parse(await call('impact', developer, intent)).confirmation };
  await call('impact', outsider, intent, 404);
  await call('tasks', manager, command, 403);
  await call('tasks', developer, { ...command, confirmation: '0'.repeat(64) }, 409);
  const privateId = resultId(await call('tasks', developer, { action: 'create_private', operationId: randomUUID(), task: { title: input.title } }));
  await call('impact', developer, { ...intent, taskId: privateId }, 403);

  // 相同提交只产生一条待建；其他窗口的旧版本不能再退回。
  const returned = await Promise.all([call('tasks', developer, command), call('tasks', developer, command)]);
  const backlogId = resultId(returned[0]);
  assert.equal(resultId(returned[1]), backlogId);
  await call('tasks', lead, { ...command, operationId: randomUUID() }, 409);
  const workspace = await state(developer);
  const row = workspace.backlog.find((item) => item.id === backlogId);
  assert.ok(row);
  assert.deepEqual([row.sourceTaskId, row.creatorId, row.title, row.priority, row.remark], [taskId, developer.id, input.title, 2, '保留原备注']);
  assert.ok(!workspace.tasks.some((task) => task.id === taskId));
  for (const table of ['v2_placements', 'v2_arrangements', 'v2_task_reminders']) {
    assert.deepEqual(await source.query(`SELECT task_id FROM ${table} WHERE task_id=?`, [taskId]), []);
  }
  const closed = z.array(z.object({ id: z.string() })).parse(await source.query('SELECT id FROM v2_arrangement_history WHERE task_id=? AND valid_until IS NOT NULL', [taskId]));
  assert.equal(closed.length, 2);
  const history = async (id: string) => v2TaskHistorySchema.parse(await call(`history?taskId=${id}`, lead));
  const original = await history(taskId);
  assert.equal(original.at(-1)?.action, 'returned_to_backlog');
  assert.equal(original.at(-1)?.snapshot.milestoneId, null);
  assert.equal(original[0]?.snapshot.milestoneId, milestoneId);

  // 再转正式只创建新任务，保留来源、备注和原创建人。
  const convert = { action: 'convert_backlog', operationId: randomUUID(), backlogId, version: row.version, task: { ...input, executorId: lead.id, periodId: nextPeriodId } };
  const newId = resultId(await call('projects', lead, convert));
  assert.equal(resultId(await call('projects', lead, convert)), newId);
  assert.notEqual(newId, taskId);
  const after = await state();
  const created = after.tasks.find((task) => task.id === newId);
  assert.equal(created?.creatorId, developer.id);
  assert.equal(created?.remark, row.remark);
  assert.equal(created?.executorId, lead.id);
  assert.ok(!after.backlog.some((item) => item.id === backlogId));
  assert.equal((await history(newId))[0]?.sourceTaskId, taskId);
  assert.deepEqual(await history(taskId), original);

  // 当前状态生效，回退前后均要重新校验。
  let version = 0;
  for (const status of ['in_progress', 'completed', 'not_started']) {
    await call('tasks', lead, { action: 'set_status', operationId: randomUUID(), taskId: newId, version, status,
      ...(status === 'completed' ? { completion: { actualDays: 1, aiContribution: 'none' } } : {}) });
    const check = { ...intent, taskId: newId, version: ++version };
    const impact = v2ImpactSchema.parse(await call('impact', lead, check));
    assert.equal(impact.blockers.length > 0, status !== 'not_started');
    await call('tasks', lead, { ...check, operationId: randomUUID(), confirmation: impact.confirmation }, status === 'not_started' ? 200 : 409);
  }
  console.log('退回待建真实 API 验证通过：权限、并发、排期、提醒、历史、新任务与状态回退。');
}
