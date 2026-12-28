import { periodOrderSource } from './period-order.js';
import { projectItemIds } from './project-orders.js';
import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { V2PlanningCommand, V2ReportCommand } from '@ntfs/contracts';
import { checkRule, requireActiveProject, requireVersion, type V2Context } from './context.js';
import { V2ViewOrderRepository } from './view-order.repository.js';
import { V2PlanningRepository } from './planning.repository.js';
import { shiftDate } from './calendar.js';
import { requireConfirmation } from './impact.js';
import { confirmReport, editReport, reorderScoped } from './shared-report.js';
import { buildWeeklyState } from './weekly-state.js';
import { weeklyPeopleIds } from './weekly-people.js';

/** 排序只修改本人偏好；项目须当前可见，日期管理仍要求团队负责人。 */
export function authorizePlanning(context: V2Context, command: V2PlanningCommand): void {
  if (!context.teamId) throw new ForbiddenException('请先加入团队。');
  if (command.action === 'reorder_tasks' || command.action === 'reorder_project_items') {
    requireActiveProject(context, command.projectId);
  } else if ((command.action === 'change_periods' || command.action === 'set_period_window') && !context.teamLeader) throw new ForbiddenException('仅团队负责人可以维护日期与展示范围。');
}

/** 日期扩展仅在范围边缘补自然周；任意边界调整必须预览并验证历史锁定。 */
export async function mutatePlanning(manager: EntityManager, context: V2Context, command: V2PlanningCommand, today: string): Promise<string[]> {
  if (!context.teamId) throw new ForbiddenException('请先加入团队。');
  const repository = new V2PlanningRepository(manager), teamId = context.teamId;
  const orders = new V2ViewOrderRepository(manager, context.actor.id);
  if (command.action === 'set_period_window') {
    await repository.ensure(teamId, today);
    requireVersion((await repository.periodWindow(teamId)).version, command.version);
    await repository.savePeriodWindow(teamId, { before: command.before, after: command.after });
    await repository.ensurePeriodWindow(teamId, today);
    return [teamId];
  }
  if (command.action === 'extend_periods' || command.action === 'change_periods') {
    const periods = await repository.periods(teamId); requireVersion((await repository.settings(teamId)).version, command.version);
    if (command.action === 'extend_periods') {
      const edge = command.direction === 'before' ? periods[0] : periods.at(-1);
      if (!edge) throw new ConflictException('区间目录尚未初始化。');
      const startOn = command.direction === 'before' ? shiftDate(edge.startOn, -7) : shiftDate(edge.endOn, 1);
      const id = randomUUID(); await repository.insertPeriod({ id, teamId, startOn, endOn: shiftDate(startOn, 6), version: 0 }); await repository.bump(teamId); return [id];
    }
    await requireConfirmation(manager, context, { action: command.action, version: command.version, periods: command.periods }, command.confirmation, today);
    const proposed = periods.map((period) => { const change = command.periods.find((row) => row.periodId === period.id); return change ? { ...period, startOn: change.startOn, endOn: change.endOn } : period; });
    await repository.updatePeriods(periods, proposed, teamId, context.actor.id); return command.periods.map((row) => row.periodId);
  }
  let newestIds: string[] | undefined;
  let scope: string, ids: string[], allowed: string[], requested: string[];
  if (command.action === 'reorder_projects') {
    scope = command.page === 'projects' ? 'project-page:projects' : 'weekly:projects';
    // 兼容旧客户端携带区间，但区间不再决定项目组排序作用域。
    if (command.page !== 'projects' && command.periodId) {
      const periods = await repository.periods(teamId);
      if (!periods.some((row) => row.id === command.periodId)) throw new ConflictException('日期区间不存在。');
    }
    ids = context.organization.projects.filter((project) => project.teamId === teamId).map((project) => project.id);
    // 汇总页仅排序进行中项目，周报还可能包含本次区间内的归档历史。
    allowed = context.projects.filter((project) => project.teamId === teamId &&
      (!project.archivedOn || (command.page !== 'projects' && command.projectIds.includes(project.id)))).map((project) => project.id);
    requested = command.projectIds;
  } else if (command.action === 'reorder_people') {
    scope = 'weekly:people';
    ids = await weeklyPeopleIds(manager, context);
    // 人员视图只展示有任务的成员；其余周期的人员位置必须保留。
    allowed = (await weeklyPeopleIds(manager, context, true)).filter((id) => command.executorIds.includes(id)); requested = command.executorIds;
  } else if (command.action === 'reorder_project_items') {
    scope = `project-page:${command.target}:${command.projectId}`;
    const source = await projectItemIds(manager, command.projectId, command.target);
    ids = source.ids; newestIds = source.newestIds;
    // 项目页有状态/日期筛选：只替换明确提交的子集，隐藏任务仍留在原位置。
    allowed = command.ids; requested = command.ids;
  } else {
    const period = (await repository.periods(teamId)).find((row) => row.id === command.periodId);
    if (!period) throw new ConflictException('日期区间不存在。');
    const source = await periodOrderSource(manager, command.projectId, period);
    ids = source.ids; newestIds = source.newestIds;
    allowed = command.view === 'summary' ? source.summary.filter((row) => !command.executorId || row.executorId === command.executorId).map((row) => row.taskId) : source.plan.filter((row) => !command.executorId || row.executorId === command.executorId).map((row) => row.id);
    requested = command.taskIds; scope = `tasks:${command.projectId}:${command.periodId}`;
  }
  const current = await orders.order(teamId, scope, ids, newestIds);
  requireVersion(current.version, command.version);
  if (command.reset) {
    // 恢复默认作用于整个项目/区间；前端入口明确显示此范围，不只重排筛选结果。
    await orders.saveOrder(teamId, scope, [], false);
  } else {
    const next = checkRule(() => reorderScoped(current.ids, allowed, requested, current.version, command.version));
    await orders.saveOrder(teamId, scope, next);
  }
  return [teamId];
}

/** 手工稿写入前读当前来源；旧来源保存保留未同步状态，核对/重生必须精确匹配。 */
export async function mutateReport(manager: EntityManager, context: V2Context, command: V2ReportCommand): Promise<string[]> {
  if (!context.teamLeader || !context.teamId) throw new ForbiddenException('只有团队负责人可以维护共享文字稿。');
  const repository = new V2PlanningRepository(manager), { source, state } = await buildWeeklyState(manager, context, command.summaryPeriodId, command.planPeriodId);
  const saved = await repository.report(context.teamId, command.summaryPeriodId, command.planPeriodId);
  const text = command.action === 'save' ? checkRule(() => editReport(saved, command.version, command.body, command.sourceHash)) : checkRule(() => confirmReport(saved ?? state.text, command.version, command.sourceHash, source, command.action === 'regenerate'));
  await repository.saveReport(context.teamId, command.summaryPeriodId, command.planPeriodId, context.actor.id, text); return [context.teamId];
}
