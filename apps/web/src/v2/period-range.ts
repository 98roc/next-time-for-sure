import type { V2Period, V2PeriodWindow } from '@ntfs/contracts';

/** 维护弹窗与选择框共用团队窗口，按目录顺序计数，兼容跨年、非整周和维护中的预览行。 */
export function periodRange<T extends Pick<V2Period, 'startOn' | 'endOn'>>(
  periods: readonly T[], today: string, window: Pick<V2PeriodWindow, 'before' | 'after'>,
) {
  const current = periods.findIndex((period) => period.startOn <= today && today <= period.endOn);
  const visible = current < 0 ? periods : periods.slice(Math.max(0, current - window.before), current + window.after + 1);
  return { current, visible };
}

/** 仅保存首尾标识，刷新目录后按最新的真实区间顺序重新定位。 */
export type PeriodSpan = { first: string; last: string };

/** 允许倒序圈选，若某个端点已不存在则放弃临时覆盖。 */
export function periodsInSpan(periods: readonly V2Period[], span: PeriodSpan | null) {
  if (!span) return [];
  const first = periods.findIndex((row) => row.id === span.first);
  const last = periods.findIndex((row) => row.id === span.last);
  if (first < 0 || last < 0) return [];
  return periods.slice(Math.min(first, last), Math.max(first, last) + 1);
}
