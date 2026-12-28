import type { EntityManager } from 'typeorm';
import type { V2Period, V2Task, V2Arrangement } from '@ntfs/contracts';
import { V2TaskRepository } from './task.repository.js';
import { V2PlanningRepository } from './planning.repository.js';
import { summarizePeriod, type V2SummaryRow } from './history.js';
import { compareTaskOrder, newestTaskIds } from './sorting.js';
import { V2PlanningLabelsRepository } from './planning-labels.repository.js';

/** 项目汇总和周报共用区间历史。候选任务仅来自授权项目的目标区间，仍需读取这些任务的全部事件以还原回退和补录。 */
export async function readSummaries(manager: EntityManager, projectIds: string[], periods: V2Period[]) {
  const arrangements = await new V2PlanningRepository(manager).projectPeriodHistory(projectIds, periods.map((row) => row.id));
  const ids = [...new Set(arrangements.map((row) => row.taskId))];
  const events = await new V2TaskRepository(manager).history(ids);
  const labels = await new V2PlanningLabelsRepository(manager).read(ids);
  const now = new Date().toISOString();
  return periods.map((period) => summarizePeriod(period, events, arrangements, now, labels));
}

/** 同一批查询同时为浏览和手动排序提供完整来源，项目数增加不再重复读取任务和排期。 */
export async function readPeriodOrders(manager: EntityManager, projectIds: string[], periods: V2Period[]) {
  const summaries = await readSummaries(manager, projectIds, periods);
  const tasks = new V2TaskRepository(manager);
  const periodIds = periods.map((row) => row.id);
  const historicalIds = [...new Set(summaries.flat().map((row) => row.taskId))];
  const current = await tasks.periodTasks(projectIds, periodIds, historicalIds);
  const arrangements = await tasks.arrangements(current.map((task) => task.id), periodIds);

  // 先按周期分组，再按项目生成排序范围，保持原项目优先、周期次之的顺序。
  const periodsWithRows = periods.map((period, index) => {
    const scheduled = plannedIds(arrangements, period.id);
    return { periodId: period.id, summary: summaries[index] ?? [], plan: current.filter((row) => scheduled.has(row.id)) };
  });
  const sources = projectIds.flatMap((projectId) => periodsWithRows.map(({ periodId, summary, plan }) => ({
    projectId, periodId, scope: `tasks:${projectId}:${periodId}`,
    ...orderSource(summary.filter((row) => row.projectId === projectId), plan.filter((row) => row.projectId === projectId)),
  })));
  return { summaries, current, arrangements, sources };
}

function plannedIds(arrangements: V2Arrangement[], periodId: string) {
  return new Set(arrangements.filter((row) => row.periodId === periodId).map((row) => row.taskId));
}

/** 单次拖动只读取当前项目、当前周期，和双栏列表使用同一作用域。 */
export async function periodOrderSource(manager: EntityManager, projectId: string, period: V2Period) {
  const { sources } = await readPeriodOrders(manager, [projectId], [period]);
  const source = sources[0];
  if (!source) throw new Error('缺少任务排序范围');
  return source;
}

/** 合并历史总结与当前计划，筛选或切换视角时隐藏项仍保留原位置。 */
function orderSource(summary: V2SummaryRow[], plan: V2Task[]) {
  const candidates = new Map<string, { id: string; priority: number | null; createdAt: string | null }>(plan.map((row) => [row.id, { id: row.id, priority: row.priority, createdAt: row.createdAt }]));
  for (const row of summary) candidates.set(row.taskId, { id: row.taskId, priority: row.priority, createdAt: row.createdAt });
  return { newestIds: newestTaskIds([...candidates.values()]), ids: [...candidates.values()].sort(compareTaskOrder).map((row) => row.id), summary, plan };
}
