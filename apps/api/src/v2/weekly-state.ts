import { readPeriodOrders } from './period-order.js';
import { V2ViewOrderRepository } from './view-order.repository.js';
import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { V2WeeklyState } from '@ntfs/contracts';
import type { V2Context } from './context.js';
import { V2PlanningRepository } from './planning.repository.js';
import { generateReportText, presentReport, reportSourceHash, type V2ReportGroup, type V2ReportSource } from './shared-report.js';
import { hashValue } from './repository-utils.js';
import { weeklyPeopleIds } from './weekly-people.js';

/** 按当前项目权限读取历史与计划，团队整稿不会用于受限成员的自由文本输出。 */
export async function buildWeeklyState(manager: EntityManager, context: V2Context, summaryPeriodId: string, planPeriodId: string): Promise<{ state: V2WeeklyState; source: V2ReportSource }> {
  if (!context.teamId) throw new ConflictException('请先加入团队。');
  const planning = new V2PlanningRepository(manager);
  const orders = new V2ViewOrderRepository(manager, context.actor.id);
  const periods = await planning.periods(context.teamId);
  const summaryPeriod = periods.find((row) => row.id === summaryPeriodId), planPeriod = periods.find((row) => row.id === planPeriodId);
  if (!summaryPeriod || !planPeriod || periods.indexOf(planPeriod) !== periods.indexOf(summaryPeriod) + 1) throw new ConflictException('请选择相邻的总结和计划区间。');

  // 两栏和排序共用同一批工作数据，计划仍使用当前任务，历史总结按区间截止时还原。
  const { current, arrangements, summaries, sources } = await readPeriodOrders(
    manager, context.projects.map((project) => project.id), [summaryPeriod, planPeriod]);
  // 归档当期及此前的记录仍可回看。后续区间即使存在提前排好的任务也不再展示。
  const archived = new Map(context.projects.map((project) => [project.id, project.archivedOn]));
  const visible = (id: string, start: string) => (archived.get(id) ?? start) >= start;
  const summary = (summaries[0] ?? []).filter((row) => row.projectId && visible(row.projectId, summaryPeriod.startOn));
  const planTasks = new Set<string>();
  const projectIds = new Set(context.projects.filter((project) => !project.archivedOn).map((project) => project.id));
  for (const source of sources) {
    if (source.periodId === planPeriodId) {
      if (!visible(source.projectId, planPeriod.startOn)) source.plan = [];
      for (const task of source.plan) planTasks.add(task.id);
      if (source.plan.length) projectIds.add(source.projectId);
    } else if (!visible(source.projectId, summaryPeriod.startOn)) source.summary = [];
  }
  for (const row of summary) if (row.projectId) projectIds.add(row.projectId);
  const planByTask = new Map(arrangements.filter((row) => row.periodId === planPeriodId && planTasks.has(row.taskId)).map((row) => [row.taskId, row]));

  // 读取全团队项目顺序后仅投影有权项目；受限查询不回写或删除隐藏项目。
  const allProjectIds = context.organization.projects.filter((project) => project.teamId === context.teamId).map((project) => project.id);
  const fullOrder = await orders.order(context.teamId, 'weekly:projects', allProjectIds);
  const projectOrder = { ids: fullOrder.ids.filter((id) => projectIds.has(id)), version: fullOrder.version, manual: fullOrder.manual };
  const fullPeopleOrder = await orders.order(context.teamId, 'weekly:people', await weeklyPeopleIds(manager, context));
  const visiblePeople = new Set([...summary.map((row) => row.executorId), ...current.filter((task) => planByTask.has(task.id)).map((task) => task.executorId)]);
  const peopleOrder = { ...fullPeopleOrder, ids: fullPeopleOrder.ids.filter((id) => visiblePeople.has(id)) };

  // 页面各自排序；文字预览统一跟随团队负责人，再按当前阅读者权限裁剪。
  const leaderId = context.organization.teams.find((team) => team.id === context.teamId)?.leaderId ?? context.actor.id;
  const reportOrders = new V2ViewOrderRepository(manager, leaderId);
  const reportProjectOrder = leaderId === context.actor.id ? fullOrder : await reportOrders.order(context.teamId, 'weekly:projects', allProjectIds);
  const taskOrders = await taskOrderProjection(orders, context.teamId, sources, summaryPeriodId);
  const reportTaskOrders = leaderId === context.actor.id ? taskOrders : await taskOrderProjection(reportOrders, context.teamId, sources, summaryPeriodId);

  // 文字版只使用负责人顺序，数据仍按当前阅读者裁剪。
  const byTask = new Map(current.map((task) => [task.id, task]));
  const bySummary = new Map(summary.map((row) => [row.taskId, row]));
  const person = (id: string | null) => context.organization.accounts.find((account) => account.id === id)?.displayName ?? '历史成员';
  const groups = (side: 'summary' | 'plan'): V2ReportGroup[] => reportProjectOrder.ids.filter((id) => projectIds.has(id)).map((projectId) => {
    const order = reportTaskOrders.find((row) => row.projectId === projectId && row.periodId === (side === 'summary' ? summaryPeriod.id : planPeriod.id));
    return { projectId, projectName: context.organization.projects.find((project) => project.id === projectId)?.name ?? '项目', tasks: (order?.ids ?? []).flatMap((taskId) => {
      if (side === 'summary') { const row = bySummary.get(taskId); return row ? [{ taskId, title: row.title ?? '历史内容不可还原', executorName: row.executorName ?? '历史姓名不可还原', workNote: row.workNote ?? '' }] : []; }
      const row = byTask.get(taskId);
      return row ? [{ taskId, title: row.title, executorName: person(row.executorId), workNote: planByTask.get(taskId)?.workNote ?? '' }] : [];
    }) };
  });
  const relatedIds = new Set([...summary.map((row) => row.taskId), ...planByTask.keys()]);
  const source: V2ReportSource = { teamId: context.teamId, summaryPeriod, planPeriod, summary: groups('summary'), plan: groups('plan'), revision: hashValue({ tasks: current.filter((task) => relatedIds.has(task.id)).map((task) => [task.id, task.version]), summary, arrangements: arrangements.filter((row) => row.periodId === summaryPeriod.id || row.periodId === planPeriod.id), taskOrders: reportTaskOrders, projectOrder: reportProjectOrder }) };
  const saved = context.teamLeader || context.actor.isSuperAdmin ? await planning.report(context.teamId, summaryPeriod.id, planPeriod.id) : null;
  return { source, state: { summaryPeriod, planPeriod, summary, projectOrder, peopleOrder, taskOrders, text: presentReport(saved, source), generatedText: generateReportText(source), currentSourceHash: reportSourceHash(source), canEditText: context.teamLeader } };
}

/** 批量读取个人完整顺序后，仅投影当前栏可见项。顺序、版本及手动标记仍分别属于每个项目和周期。 */
async function taskOrderProjection(orders: V2ViewOrderRepository, teamId: string,
  sources: Awaited<ReturnType<typeof readPeriodOrders>>['sources'], summaryPeriodId: string): Promise<V2WeeklyState['taskOrders']> {
  const resolved = await orders.batch(teamId, sources);
  return resolved.map(({ source, order }) => {
    const { projectId, periodId } = source;
    const visible = new Set(periodId === summaryPeriodId ? source.summary.map((row) => row.taskId) : source.plan.map((row) => row.id));
    return { projectId, periodId, ...order, ids: order.ids.filter((id) => visible.has(id)) };
  });
}
