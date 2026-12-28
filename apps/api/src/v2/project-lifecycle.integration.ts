import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { v2ImpactSchema, v2WeeklyStateSchema, type V2Workspace } from '@ntfs/contracts';
import { v2ResultSchema } from './repository-utils.js';

type Actor = { id: ReturnType<typeof randomUUID>; token: string; csrf: string };
type Harness = {
  source: DataSource; leader: Actor; lead: Actor; developer: Actor; projectId: string; periodId: string; nextPeriodId: string;
  call: (path: string, actor: Actor, body?: unknown, expected?: number) => Promise<unknown>;
  state: (actor?: Actor) => Promise<V2Workspace>;
};

/** 在本地独立团队中验证归档、恢复和清空删除，夹具由主流程统一回收。 */
export async function verifyProjectLifecycle({ source, leader, lead, developer, projectId, periodId, nextPeriodId, call, state }: Harness) {
  const id = (result: unknown) => {
    const value = v2ResultSchema.parse(result).objectIds[0];
    assert.ok(value);
    return value;
  };
  const project = async () => {
    const row = (await state(lead)).projects.find((item) => item.id === projectId);
    assert.ok(row);
    return row;
  };
  const preview = async (intent: unknown) => v2ImpactSchema.parse(await call('impact', leader, intent));
  const prepare = async (change: string, blocked = false) => {
    const intent = { action: 'project_lifecycle', projectId, version: (await project()).version, change };
    const impact = await preview(intent);
    assert.equal(Boolean(impact.blockers.length), blocked, change + impact.blockers.join());
    return { ...intent, confirmation: impact.confirmation, operationId: randomUUID() };
  };
  const week = async () => v2WeeklyStateSchema.parse(await call(`weekly?summaryPeriodId=${periodId}&planPeriodId=${nextPeriodId}`, developer));

  // 项目研发负责人不能替团队负责人操作。预览之后新增工作时旧确认失效。
  const stale = await prepare('delete');
  await call('team', lead, stale, 403);
  const backlog = { action: 'create_backlog', operationId: randomUUID(), title: '保留待建', priority: 2, projectId };
  const backlogId = id(await call('projects', lead, backlog));
  await call('team', leader, stale, 409);
  const outdated = await prepare('archive');
  const milestoneId = id(await call('projects', lead, { action: 'create_milestone', operationId: randomUUID(), projectId, title: '保留目标', expectedOn: null }));
  await call('team', leader, outdated, 409);
  const task = { projectId, executorId: developer.id, title: '归档任务', priority: 2, periodId, plannedDays: 1, additionalArrangements: [{ periodId: nextPeriodId, plannedDays: 2 }] };
  const taskId = id(await call('tasks', lead, { action: 'create_project', task, operationId: randomUUID() }));
  await call('team', leader, await prepare('archive', true), 409);
  await call('tasks', developer, { action: 'set_status', taskId, version: 0, status: 'completed', completion: { actualDays: 1, aiContribution: 'none' }, operationId: randomUUID() });

  // 已完成任务允许归档，历史可读，未来计划不再包含该任务，旧页面不能写入。
  const before = await week();
  assert.ok(before.summary.some((row) => row.taskId === taskId));
  const archive = await prepare('archive');
  await call('team', leader, archive);
  await call('team', leader, archive);
  const archived = await project();
  assert.ok(archived.archivedOn);
  assert.equal(archived.canManage || archived.canContribute || archived.canCreate || archived.canConfirmMilestone, false);
  const after = await week();
  assert.deepEqual(after.summary, before.summary);
  assert.ok(!after.taskOrders.some((row) => row.periodId === nextPeriodId && row.ids.includes(taskId)));
  await call('projects', leader, { ...backlog, operationId: randomUUID() }, 403);
  await call('members-impact', leader, { projectId, version: archived.version, members: archived.members }, 409);
  await call('tasks', developer, { action: 'set_status', taskId, version: 1, status: 'not_started', operationId: randomUUID() }, 403);
  await call('team', leader, await prepare('restore'));
  assert.ok((await project()).canManage);

  // 逐类清空，最后只剩一条已完成的正式任务时仍不能删除项目。
  for (const intent of [{ action: 'delete_backlog', backlogId, version: 0 }, { action: 'delete_milestone', milestoneId, version: 0 }]) {
    await call('projects', leader, { ...intent, confirmation: (await preview(intent)).confirmation, operationId: randomUUID() });
  }
  await call('team', leader, await prepare('delete', true), 409);
  const version = (await state()).tasks.find((row) => row.id === taskId)?.version;
  const deletion = await preview({ action: 'delete_task', taskId, version });
  await call('tasks', leader, { action: 'delete', taskId, version, confirmation: deletion.confirmation, operationId: randomUUID() });
  const remove = await prepare('delete');
  await call('team', leader, remove);
  await call('team', leader, remove);
  assert.ok(!(await state()).projects.some((row) => row.id === projectId));
  assert.deepEqual(await source.query("SELECT action FROM v2_object_events WHERE project_id=? AND action LIKE 'project.%' ORDER BY action", [projectId]),
    [{ action: 'project.archived' }, { action: 'project.deleted' }, { action: 'project.restored' }]);
  console.log('Project lifecycle HTTP and MySQL checks passed.');
}
