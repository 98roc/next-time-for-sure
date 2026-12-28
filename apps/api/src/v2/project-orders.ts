import { newestTaskIds } from './sorting.js';
import type { V2Backlog } from '@ntfs/contracts';
import type { EntityManager } from 'typeorm';
import type { V2Context } from './context.js';
import { V2ViewOrderRepository } from './view-order.repository.js';
import { V2TaskRepository } from './task.repository.js';
import { V2ProjectRepository } from './project.repository.js';

function itemOrder(rows: { id: string; createdAt: string | null }[]) {
  return { ids: rows.map((row) => row.id), newestIds: newestTaskIds(rows) };
}

/** 项目页任务含删除后的历史标识，使历史汇总与当前列表使用同一项目顺序。 */
export async function projectItemIds(manager: EntityManager, projectId: string, target: 'tasks' | 'backlog') {
  const rows = target === 'backlog' ? await new V2ProjectRepository(manager).backlog([projectId]) : await new V2TaskRepository(manager).orderItems([projectId]);
  return itemOrder(rows);
}

/** 项目页顺序独立于周计划；全团队项目先合并再投影，受限读取不删除隐藏对象。 */
export async function readProjectOrders(manager: EntityManager, context: V2Context, backlog: V2Backlog[]) {
  if (!context.teamId) return [];
  const repository = new V2ViewOrderRepository(manager, context.actor.id);
  const all = context.organization.projects.filter((row) => row.teamId === context.teamId).map((row) => row.id);
  const projectIds = context.projects.map((project) => project.id);
  const tasks = await new V2TaskRepository(manager).orderItems(projectIds);
  const sources = projectIds.flatMap((id) => [
    { scope: `project-page:tasks:${id}`, ...itemOrder(tasks.filter((row) => row.projectId === id)) },
    { scope: `project-page:backlog:${id}`, ...itemOrder(backlog.filter((row) => row.projectId === id)) },
  ]);

  // 工作区已有待建列表，当前有效任务之外还需保留已删除任务的历史位置。
  const orders = await repository.batch(context.teamId, [{ scope: 'project-page:projects', ids: all }, ...sources]);
  const visible = new Set(projectIds);
  return orders.map(({ source, order }) => ({
    scope: source.scope, ...order,
    ids: source.scope === 'project-page:projects' ? order.ids.filter((id) => visible.has(id)) : order.ids,
  }));
}
