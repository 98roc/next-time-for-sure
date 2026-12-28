import { DeskHeading } from '../layout/desk-heading';
import { Avatar, ProjectMark } from '../layout/portraits';
import { Icon } from '../layout/icon';
import { useProjectSort } from './project-sort';
import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { type V2SummaryRow } from '@ntfs/contracts';
import { useWorkspace } from './workspace';
import { PeriodSelect, usePeriodOptions } from './period-select';
import { useModal } from './modal';
import { currentPeriod, Feedback, periodLabel, PlanningBadge, StatusBadge } from './controls';
import { readSummary } from './api';
import { TaskEditor, TaskHistory } from './task-editor';
import { TaskCreate } from './task-create';
import { AddBacklog, BacklogSummary, BacklogList } from './backlog';
import { MilestonePanel } from './milestones';
import { useMilestoneNavigation } from './milestone-navigation';
import { ProjectSettingsButton } from './project-form';
import { useOverviewNavigation, useProjectScroll } from './project-navigation';
import { ProjectHeading, type ProjectEntry } from './project-heading';
import { TeamFilter } from './team-filter';

/** 项目汇总、项目内页和里程碑总览共用当前授权项目，不建立独立任务副本。 */
export function ProjectsPageV2() {
  const { data } = useWorkspace(), [params, setParams] = useSearchParams();
  const navigate = useNavigate(), location = useLocation();
  const state: unknown = location.state;
  const source = typeof state === 'object' && state !== null && 'projectSource' in state ? state.projectSource : null;
  const fromList = source === 'weekly' || source === 'overview';
  const heading = useRef<HTMLElement>(null);
  const selected = params.get('project'), tab = params.get('tab') ?? 'tasks';
  const project = data.projects.find((row) => row.id === selected);

  // 详情与汇总共用主滚动容器，进入详情时避免继承列表的滚动距离。
  useLayoutEffect(() => {
    const main = heading.current?.closest('main');
    if (main) main.scrollTop = 0;
  }, [selected]);

  if (!project) return <ProjectSummary />;

  const backlogCount = data.backlog.filter((row) => row.projectId === project.id).length;
  const roles = (role: string) => project.members.filter((row) => row.roles.some((value) => value === role)).map((row) => data.accounts.find((account) => account.id === row.accountId)?.displayName ?? '历史成员').join('、');
  return <>
    <button className="nt-link" onClick={() => fromList ? void navigate(-1) : setParams(project.archivedOn ? { view: 'archived' } : {}, { replace: true })}>
      {source === 'weekly' ? '← 返回周报与周计划' : '← 项目汇总'}
    </button>
    <header ref={heading} className="v2-page-heading nt-row nt-between">
      <div className="v2-project-identity">
        <h2><ProjectMark project={project} /> {project.name}{project.archivedOn && <small className="nt-muted"> · 已归档</small>}</h2>
        <p className="nt-muted">研发负责人 {roles('project_lead')} · 项目经理 {roles('project_manager')} · {project.members.length} 位成员</p>
      </div>
      <ProjectSettingsButton project={project} />
    </header>
    <div className="nt-tabs">
      {[{ id: 'tasks', label: '任务' }, { id: 'milestones', label: '里程碑' }, { id: 'backlog', label: '待建任务' }].map((item) =>
        <button key={item.id} aria-pressed={tab === item.id}
          onClick={() => setParams({ project: project.id, tab: item.id }, { replace: true, state })}>
          {item.label}
          {item.id === 'backlog' && backlogCount > 0 && <span className="v2-backlog-count">{backlogCount}</span>}
        </button>)}
    </div>
    {tab === 'milestones' ? <MilestonePanel projectId={project.id} />
      : tab === 'backlog' ? <BacklogList projectId={project.id} />
      : <ProjectTasks projectId={project.id} />}
  </>;
}

/** 项目状态沿用原地址，日期及临时范围仅随本次汇总访问恢复。 */
function ProjectSummary() {
  const { data, user } = useWorkspace(), [params, setParams] = useSearchParams(), openMilestones = useMilestoneNavigation();
  const { initial, save } = useOverviewNavigation();
  const periodOptions = usePeriodOptions(initial?.span);
  const archived = params.get('view') === 'archived';
  const active = data.projects.filter((row) => !row.archivedOn);
  const history = data.projects.filter((row) => row.archivedOn);
  const projectSort = useProjectSort(active.map((row) => row.id), 'projects');
  const [sorting, setSorting] = useState(false);
  const [periodId, setPeriod] = useState(() => initial && data.periods.some((row) => row.id === initial.periodId)
    ? initial.periodId : currentPeriod(data.periods, data.today));
  const query = useQuery({ queryKey: ['v2', 'summary', user.id, user.isSuperAdmin, data.team?.id, periodId], queryFn: () => readSummary(periodId, data.team?.id), enabled: !archived && Boolean(periodId), refetchInterval: 10000 });
  const heading = useProjectScroll(initial, archived || !periodId || Boolean(query.data));
  const entry = (anchor: string): ProjectEntry => ({
    source: 'overview', anchor, save: (link) => save(link, { periodId, span: periodOptions.span }),
  });

  return <>
    <header ref={heading}><DeskHeading kind="projects" title="项目汇总">{data.team?.name ?? '未加入团队'} · {archived ? history.length : active.length} 个{archived ? '已归档' : '进行中'}项目</DeskHeading></header>
    <div className="nt-tools">
      <div className="w-segment" role="group" aria-label="项目状态">
        <button aria-pressed={!archived} onClick={() => setParams({})}>进行中</button>
        <button aria-pressed={archived} onClick={() => { setSorting(false); setParams({ view: 'archived' }); }}>已归档</button>
      </div>
      {!archived && <div className="nt-row v2-project-tools">
        {data.team && <button aria-pressed={sorting} className={sorting ? 'nt-primary' : undefined} onClick={() => setSorting(!sorting)}><Icon name={sorting ? 'tick' : 'sort'} />{sorting ? '完成排序' : '项目排序'}</button>}
        {sorting && projectSort.reset}
        <PeriodSelect options={periodOptions} label="汇总日期区间" value={periodId} onChange={setPeriod} />
      </div>}
      <div className="nt-row desk-end"><TeamFilter />{!archived && <button className="nt-primary" onClick={() => openMilestones()}><Icon name="flag" />里程碑总览</button>}</div>
    </div>
    {archived ? <>
      {history.map((row) => <article key={row.id} className="nt-project">
        <ProjectHeading projectId={row.id} entry={entry(row.id)} handle={null} details={<p className="nt-muted">{row.archivedOn} 归档</p>} actions={<ProjectSettingsButton project={row} />} />
      </article>)}
      {!history.length && <div className="nt-empty">暂无已归档项目</div>}
    </> : query.isPending && periodId ? <p role="status">正在读取区间执行情况…</p>
      : query.error ? <Feedback error={query.error.message} />
      : <ProjectOverview summary={query.data ?? []} entry={entry} sort={projectSort} sorting={sorting} />}
  </>;
}

/** 历史汇总的名称、执行人和状态来自区间末快照；点开后明确当前任务状态。 */
function ProjectOverview({ summary, entry, sort, sorting }: { summary: V2SummaryRow[]; entry: (id: string) => ProjectEntry; sorting: boolean; sort: ReturnType<typeof useProjectSort> }) {
  const { data } = useWorkspace();
  return <div ref={sort.root}>{sort.feedback}<div {...sort.listProps}>{sort.ids.map((id) => {
    const project = data.projects.find((row) => row.id === id); if (!project) return null;
    if (sorting) return <div className="v2-project-sort-row" key={id} {...sort.rowProps(id)}>{sort.handle(id, project.name, true)}</div>;
    const rows = summary.filter((row) => row.projectId === project.id).sort((a, b) => (a.priority ?? 3) - (b.priority ?? 3) || (a.createdAt ?? '9999').localeCompare(b.createdAt ?? '9999') || a.taskId.localeCompare(b.taskId));
    return <ProjectSummaryCard key={project.id} projectId={project.id} rows={rows} entry={entry(project.id)} projectSort={sort} />;
  })}{!sort.ids.length && <div className="nt-empty">暂无进行中的项目</div>}</div></div>;
}

/** 项目标题集中展示区间统计与任务排序入口；排序仍沿用项目页的原有权限及作用域。 */
function ProjectSummaryCard({ projectId, rows, entry, projectSort }: { entry: ProjectEntry; projectId: string; rows: V2SummaryRow[]; projectSort: ReturnType<typeof useProjectSort> }) {
  const { data } = useWorkspace();
  const taskSort = useProjectSort(rows.map((row) => row.taskId), 'tasks', projectId);
  const project = data.projects.find((row) => row.id === projectId);
  if (!project) return null;
  const hasBacklog = data.backlog.some((row) => row.projectId === projectId);

  return <article className="nt-project" {...projectSort.rowProps(projectId)}>
    <ProjectHeading projectId={projectId} entry={entry} handle={projectSort.handle(projectId, project.name)} actions={<><AddBacklog projectId={projectId} />{taskSort.reset}</>}
      details={<p className="nt-muted v2-project-counts"><span>区间任务 {rows.length}</span><span>未开始 {rows.filter((row) => row.status === 'not_started').length}</span><span>进行中 {rows.filter((row) => row.status === 'in_progress').length}</span><span>已完成 {rows.filter((row) => row.status === 'completed').length}</span></p>} />
    <div className={`nt-columns ${hasBacklog ? '' : 'nt-full'}`}>
      <section className="nt-section"><SummaryTable rows={rows} sort={taskSort} /></section>
      {hasBacklog && <section className="nt-section v2-overview-backlog"><BacklogSummary projectId={projectId} /></section>}
    </div>
  </article>;
}

/** 项目汇总表突出执行情况，未知历史不推算为未开始或已完成。 */
function SummaryTable({ rows, sort }: { rows: V2SummaryRow[]; sort: ReturnType<typeof useProjectSort> }) {
  const { data } = useWorkspace(), modal = useModal();
  const ordered = sort.ids.flatMap((id) => rows.filter((row) => row.taskId === id));
  return <div ref={sort.root}>{sort.feedback}<div {...sort.listProps}>{rows.length ? <div className="nt-scroll"><table className="nt-table"><thead><tr><th>任务</th><th>执行人</th><th>优先级</th><th>状态</th></tr></thead><tbody>{ordered.map((row) => <tr key={row.taskId} {...sort.rowProps(row.taskId)}><td>{sort.handle(row.taskId, row.title ?? '历史任务')}<button className="nt-link" onClick={() => { const task = data.tasks.find((item) => item.id === row.taskId); modal.open(task ? <TaskEditor task={task} /> : <TaskHistory taskId={row.taskId} />); }}>{row.title ?? '历史内容不可还原'}</button>{row.planning === 'unplanned' && <PlanningBadge>计划外</PlanningBadge>}{row.historyIncomplete && <small className="v2-outside">早期历史不完整</small>}</td><td><span className="desk-person">{row.executorId && <Avatar account={data.accounts.find((account) => account.id === row.executorId) ?? { id: row.executorId }} size={25} />}{row.executorName ?? '历史姓名不可还原'}</span></td><td>{row.priority ?? '—'}</td><td><StatusBadge status={row.status} /></td></tr>)}</tbody></table></div> : <div className="nt-empty">该区间暂无安排或执行记录</div>}</div></div>;
}

/** 任务页默认全部未完成，日期筛选不默认隐藏积压和未来安排。 */
function ProjectTasks({ projectId }: { projectId: string }) {
  const periodOptions = usePeriodOptions();
  const { data } = useWorkspace(), modal = useModal(), [completed, setCompleted] = useState(false), [periodId, setPeriod] = useState('all');
  const project = data.projects.find((row) => row.id === projectId);
  const rows = data.tasks.filter((task) => task.projectId === projectId && (project?.archivedOn || completed ? task.status === 'completed' : task.status !== 'completed') && (periodId === 'all' || data.arrangements.some((row) => row.taskId === task.id && row.periodId === periodId))).sort((a, b) => a.priority - b.priority);
  const sort = useProjectSort(rows.map((row) => row.id), 'tasks', projectId);
  const ordered = sort.ids.flatMap((id) => rows.filter((row) => row.id === id));
  return <div ref={sort.root}><div className="nt-tools"><div className="nt-row">{project?.archivedOn ? <strong>已完成任务</strong> : <select aria-label="任务状态范围" value={completed ? 'done' : 'unfinished'} onChange={(event) => setCompleted(event.target.value === 'done')}><option value="unfinished">全部未完成</option><option value="done">已完成</option></select>}<PeriodSelect options={periodOptions} label="任务日期区间" value={periodId} allLabel="全部日期区间" onChange={setPeriod} /></div><div className="nt-row">{sort.reset}<AddBacklog projectId={projectId} />{project?.canCreate && <button className="nt-primary" onClick={() => modal.open(<TaskCreate projectId={projectId} {...(periodId !== 'all' ? { periodId } : {})} batch />)}>＋ 批量新增</button>}</div></div>{sort.feedback}<div className="nt-project nt-scroll" {...sort.listProps}><table className="nt-table"><thead><tr><th>任务名称</th><th>执行人</th><th>优先级</th><th>状态</th><th>日期区间 / 里程碑</th></tr></thead><tbody>{ordered.map((task) => <tr key={task.id} {...sort.rowProps(task.id)}><td>{sort.handle(task.id, task.title)}<button className="nt-link" onClick={() => modal.open(<TaskEditor task={task} />)}>{task.title}</button></td><td><span className="desk-person"><Avatar account={data.accounts.find((row) => row.id === task.executorId) ?? { id: task.executorId }} size={25} />{data.accounts.find((row) => row.id === task.executorId)?.displayName ?? '历史成员'}</span></td><td>{task.priority}</td><td><StatusBadge status={task.status} /></td><td>{data.arrangements.filter((row) => row.taskId === task.id).map((row) => { const period = data.periods.find((item) => item.id === row.periodId); return <div className="nt-date" key={row.periodId}>{period ? periodLabel(period) : '区间不存在'}</div>; })}<span className="nt-muted">{data.milestones.find((row) => row.id === task.milestoneId)?.title ?? '未关联里程碑'}</span></td></tr>)}</tbody></table>{!rows.length && <div className="nt-empty">暂无符合条件的任务</div>}</div></div>;
}
