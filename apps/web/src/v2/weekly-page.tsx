import { DeskHeading } from '../layout/desk-heading';
import { Icon } from '../layout/icon';
import { useWeeklyNavigation, useProjectScroll } from './project-navigation';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { createOperationId } from '../identity/operation-id';
import { useWorkspace } from './workspace';
import { PeriodSelect, usePeriodOptions } from './period-select';
import { useModal } from './modal';
import { readWeekly } from './api';
import { currentPeriod, Feedback, useAction } from './controls';
import { PeriodEditor } from './planning-dialogs';
import { WeeklyReport } from './weekly-report';
import { WeeklyGroups } from './weekly-groups';
import { OrderMenu } from './order-menu';
import { useMilestoneNavigation } from './milestone-navigation';
import { TeamFilter } from './team-filter';

/** 两侧日期按维护后的顺序联动；边界扩展只补目录，不结转或复制任务。 */
export function WeeklyPageV2() {
  const { data, user, run } = useWorkspace(), modal = useModal(), action = useAction(), openMilestones = useMilestoneNavigation();
  const { initial, save } = useWeeklyNavigation();
  const periodOptions = usePeriodOptions(initial?.span);
  const [pair, setPair] = useState(() => {
    if (initial && data.periods.some((row, index) => row.id === initial.pair.summary && data.periods[index + 1]?.id === initial.pair.plan)) return initial.pair;
    const id = currentPeriod(data.periods, data.today), index = data.periods.findIndex((row) => row.id === id);
    return { summary: id, plan: data.periods[index + 1]?.id ?? '' };
  });
  const [view, setView] = useState<'project' | 'people'>(initial?.view ?? 'project'), [filter, setFilter] = useState(() => initial && data.projects.some((project) => project.id === initial.filter) ? initial.filter : 'all'), [sorting, setSorting] = useState(false);
  const query = useQuery({ queryKey: ['v2', 'weekly', user.id, user.isSuperAdmin, data.team?.id, pair.summary, pair.plan], queryFn: () => readWeekly(pair.summary, pair.plan, data.team?.id), enabled: Boolean(pair.summary && pair.plan), refetchInterval: 10000 });
  const heading = useProjectScroll(initial, Boolean(query.data));
  const options = data.projects.filter((row) => !row.archivedOn || query.data?.projectOrder.ids.includes(row.id));
  const selected = options.some((row) => row.id === filter) ? filter : 'all';
  const order = view === 'project' ? query.data?.projectOrder : query.data?.peopleOrder;
  /** 恢复当前视角的本人顺序，作用于所有周期，保留另一个视角的顺序。 */
  function resetOrder() {
    if (!order) return;
    void action.act(() => run('planning', view === 'project'
      ? { action: 'reorder_projects', page: 'weekly', reset: true, operationId: createOperationId(), version: order.version, projectIds: [] }
      : { action: 'reorder_people', reset: true, operationId: createOperationId(), version: order.version, executorIds: [] }));
  }
  async function select(side: 'summary' | 'plan', id: string) {
    const index = data.periods.findIndex((row) => row.id === id); if (index < 0) return;
    let adjacent = data.periods[index + (side === 'summary' ? 1 : -1)]?.id;
    if (!adjacent) {
      const result = await run('planning', { action: 'extend_periods', operationId: createOperationId(), direction: side === 'summary' ? 'after' : 'before', version: data.teamVersion }); adjacent = result.objectIds[0];
    }
    if (adjacent) setPair(side === 'summary' ? { summary: id, plan: adjacent } : { summary: adjacent, plan: id });
  }
  return <><header ref={heading}><DeskHeading kind="weekly" title="周报与周计划">{data.team?.name} · 按项目回顾进展，安排下一周的工作</DeskHeading></header>
    <div className="w-toolbar"><div className="w-row"><div className="w-segment" role="group" aria-label="查看视角"><button aria-pressed={view === 'project'} onClick={() => { setView('project'); setSorting(false); }}>按项目</button><button aria-pressed={view === 'people'} onClick={() => { setView('people'); setSorting(false); }}>按人员</button></div>
      {data.team && <button className={`w-button ${sorting ? 'primary' : ''}`} aria-pressed={sorting} onClick={() => setSorting(!sorting)}><Icon name={sorting ? 'tick' : 'sort'} />{sorting ? '完成排序' : view === 'project' ? '项目排序' : '人员排序'}</button>}
      {sorting && order && <OrderMenu label={view === 'project' ? '项目排序选项' : '人员排序选项'} scope={`本人周报与周计划所有周期的全部${view === 'project' ? '项目' : '人员'}`} disabled={action.busy || !order.manual} onReset={resetOrder} />}
    </div><label className="w-filter"><select aria-label="筛选项目" disabled={sorting} value={selected} onChange={(event) => setFilter(event.target.value)}><option value="all">全部项目</option>{options.map((row) => <option key={row.id} value={row.id}>{row.name}{row.archivedOn ? ' · 已归档' : ''}</option>)}</select></label>
      <div className="w-row weekly-actions">
        <TeamFilter /><button className="w-button" onClick={() => modal.open(<PeriodEditor />)}><Icon name="date" />日期区间</button>
        <button className="w-button primary" disabled={!query.data} onClick={() => modal.open(<WeeklyReport summaryId={pair.summary} planId={pair.plan} />)}><Icon name="doc" />文字版{query.data?.text.stale ? ' · 待同步' : ''}</button>
        <button className="w-button" onClick={() => openMilestones()}><Icon name="flag" />里程碑</button>
      </div>
    </div>
    <Feedback error={action.error} />
    <div className="w-periods">
      {(['summary', 'plan'] satisfies Array<'summary' | 'plan'>).map((side) =>
        <label key={side} className="w-field">
          <span className="period-name"><Icon name={side === 'summary' ? 'sub' : 'date'} />{side === 'summary' ? '工作总结' : '工作安排'}</span>
          <span className="period-choice">
            <PeriodSelect options={periodOptions} label={side === 'summary' ? '总结区间' : '计划区间'} value={pair[side]} disabled={action.busy}
              onChange={(id) => { void action.act(() => select(side, id)); }} />
            <Icon name="down" size={15} />
          </span>
        </label>)}
    </div>
    {query.error && <Feedback error={query.error.message} />}{query.isPending && pair.plan && <p role="status">正在读取执行事实和任务安排…</p>}{!data.team && <div className="w-empty">加入团队后可查看周报与周计划。</div>}
    {query.data && <WeeklyGroups key={`${pair.summary}:${pair.plan}`} state={query.data} filter={sorting ? 'all' : selected} view={view} sorting={sorting}
      initialExpanded={pair === initial?.pair ? initial.expanded : undefined}
      onProjectOpen={(link, expanded) => save(link, { pair, view, filter: selected, expanded, span: periodOptions.span })} />}
  </>;
}
