import { TaskRemark } from './task-remark';
import { CompletionTime } from './completion-time';
import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { upcomingTaskReminders, v2AiContributionLabels, v2StatusLabels, v2StatusSchema, v2TaskEditSchema, type V2ArrangementInput, type V2ImpactIntent, type V2ProjectTaskInput, type V2Task, type V2TaskEdit } from '@ntfs/contracts';
import { createOperationId } from '../identity/operation-id';
import { useWorkspace, WorkspaceRefreshNotice } from './workspace';
import { ModalPage, useModal } from './modal';
import { Feedback, Field, StatusBadge, useAction } from './controls';
import { PriorityField, TaskFields } from './task-fields';
import { Confirmation, Confirmations } from './confirmation';
import { readHistory } from './api';
import { TaskArrangements } from './task-arrangements';
import { taskCompletion, TaskResultFields } from './task-results';
import { orderArrangements } from './arrangement-order';
import { TaskReminderButton } from './task-reminder';
import './task-editor.css';

/** 共用详情分离任务字段、周期安排及完成结果，权限按字段执行，整份草稿一次保存。 */
export function TaskEditor({ task }: { task: V2Task }) {
  const { data, user, run, notify, refresh } = useWorkspace(), modal = useModal(), action = useAction(), formId = useId();
  const project = data.projects.find((row) => row.id === task.projectId), manage = task.kind === 'private' || Boolean(project?.canManage), self = task.executorId === user.id;
  const canContribute = task.kind === 'private' || project?.canContribute !== false;
  const canStatus = canContribute && (manage || self), canDelete = canContribute && (manage || (task.creatorId === user.id && task.status === 'not_started'));
  const [originalArrangements] = useState(() => orderArrangements(data.arrangements.filter((row) => row.taskId === task.id).map(({ periodId, plannedDays, workNote, unplanned }) => ({ periodId, plannedDays, workNote: workNote ?? '', unplanned: unplanned ?? undefined })), data.periods));
  const [arrangements, setArrangements] = useState<V2ArrangementInput[]>(originalArrangements);
  const [draft, setDraft] = useState<V2ProjectTaskInput>({ projectId: task.projectId ?? '', title: task.title, remark: task.remark ?? '', priority: task.priority, executorId: task.executorId, milestoneId: task.milestoneId, periodId: originalArrangements[0]?.periodId ?? '', plannedDays: originalArrangements[0]?.plannedDays ?? null });
  const [status, setStatus] = useState(task.status), [completion, setCompletion] = useState(() => taskCompletion(task));
  const storedReminder = data.taskReminders?.find((row) => row.taskId === task.id);
  const [initialReminder] = useState(() => storedReminder?.plan ?? null);
  const [reminder, setReminder] = useState(initialReminder);
  const reminderChanged = JSON.stringify(reminder) !== JSON.stringify(initialReminder);
  const nextReminder = reminderChanged ? (reminder ? upcomingTaskReminders(reminder, Date.now()).first : null)
    : (storedReminder?.nextAt ? Date.parse(storedReminder.nextAt) : null);
  const [initialCategory] = useState(() => data.placements.find((row) => row.taskId === task.id)?.categoryId ?? '');
  const [categoryId, setCategoryId] = useState(initialCategory);
  const detailsChanged = draft.title !== task.title || draft.priority !== task.priority || draft.executorId !== task.executorId || draft.milestoneId !== task.milestoneId;
  const arrangementDetails = (rows: V2ArrangementInput[]) => rows.map((row) => ({ periodId: row.periodId, plannedDays: row.plannedDays, workNote: row.workNote ?? '' }));
  const arrangementsChanged = task.kind === 'project' && JSON.stringify(arrangementDetails(arrangements)) !== JSON.stringify(arrangementDetails(originalArrangements));
  const planningLabels = arrangements.flatMap((row) => {
    const old = originalArrangements.find((item) => item.periodId === row.periodId);
    return old && row.unplanned !== undefined && row.unplanned !== old.unplanned ? [{ periodId: row.periodId, unplanned: row.unplanned }] : [];
  });
  const periodsChanged = arrangements.length !== originalArrangements.length || originalArrangements.some((row) => !arrangements.some((item) => item.periodId === row.periodId));
  const completionChanged = completion.startedAt !== (task.startedAt ?? null) || completion.completedAt !== (task.completedAt ?? undefined) || completion.actualDays !== (task.actualDays ?? null) || completion.aiContribution !== (task.aiContribution ?? null);
  const remarkChanged = (draft.remark ?? '').trim() !== (task.remark ?? '');
  const dirty = remarkChanged || reminderChanged || detailsChanged || arrangementsChanged || planningLabels.length > 0 || completionChanged || status !== task.status || categoryId !== initialCategory;
  const current = data.tasks.find((row) => row.id === task.id), stale = !current || current.version !== task.version;
  // 历史空结果只在本次完成或编辑结果时要求补齐，改名称不会触发历史补录。
  const requireResults = status === 'completed' && (task.status !== 'completed' || completionChanged);

  function changeStatus(next: V2Task['status']) {
    setStatus(next);
    if (next !== 'completed') setCompletion((value) => ({ actualDays: value.actualDays, aiContribution: value.aiContribution, startedAt: next === 'in_progress' ? new Date().toISOString() : null }));
    if (next === 'completed' && task.kind === 'project' && status !== 'completed') setCompletion((value) => ({ ...value, aiContribution: value.aiContribution ?? 'high' }));
  }
  async function save(confirmations: { arrangement?: string; milestone?: string } = {}) {
    const command: V2TaskEdit = { action: 'save_task', operationId: createOperationId(), taskId: task.id, version: task.version,
      ...(remarkChanged ? { remark: draft.remark ?? '' } : {}),
      ...(reminderChanged && status !== 'completed' ? { reminder } : {}),
      ...(planningLabels.length ? { planningLabels } : {}),
      ...(detailsChanged ? { details: task.kind === 'private' ? { kind: 'private', title: draft.title, priority: draft.priority } : { kind: 'project', title: draft.title, priority: draft.priority, executorId: draft.executorId, milestoneId: draft.milestoneId } } : {}),
      ...(status !== task.status ? { status } : {}), ...(draft.executorId === user.id && categoryId && categoryId !== initialCategory ? { categoryId } : {}),
      ...(confirmations.milestone ? { milestoneConfirmation: confirmations.milestone } : {}),
      ...(arrangementsChanged ? { arrangements, ...(confirmations.arrangement ? { arrangementConfirmation: confirmations.arrangement } : {}) } : {}),
      ...((task.kind === 'project' && status === 'completed' && (completionChanged || requireResults)) || (task.kind === 'private' && completionChanged && status === 'completed') ? { completion } : {}),
    };
    const parsed = v2TaskEditSchema.safeParse(command); if (!parsed.success) throw new Error('请检查任务字段、周期安排及投入数值。');
    try {
      await run('edit', parsed.data);
    } catch (error) {
      // 回读新目标的可关联状态，返回编辑页后可保留其他字段重新选择。
      if (draft.milestoneId && draft.milestoneId !== task.milestoneId) void refresh();
      throw error;
    }
    notify(self && draft.executorId !== user.id ? '已改派，该任务不再显示在我的工作中。' : '任务已保存。');
  }
  function submit() {
    const intents: V2ImpactIntent[] = [];
    if (task.milestoneId && task.milestoneId !== draft.milestoneId) intents.push({ action: 'unlink_milestone', taskId: task.id, version: task.version });
    if (periodsChanged) intents.push({ action: 'save_arrangements', taskId: task.id, version: task.version, arrangements });
    if (intents.length) modal.push(<Confirmations intents={intents} label="确认保存修改" onConfirm={(values) => save(Object.fromEntries(intents.map((intent, index) => [intent.action === 'unlink_milestone' ? 'milestone' : 'arrangement', values[index]])))} onDone={modal.finish} />);
    else void action.act(async () => { await save(); modal.finish(); });
  }
  // 退回以已保存版本为准，不把未保存的编辑混入状态转换。
  function leaveTask(action: 'return_to_backlog' | 'delete') {
    const target = { taskId: task.id, version: task.version };
    const returning = action === 'return_to_backlog';
    modal.push(<Confirmation intent={{ ...target, action: returning ? action : 'delete_task' }}
      label={returning ? '退回待建' : '删除任务'} danger={!returning}
      onConfirm={(confirmation) => run('tasks', { ...target, action, operationId: createOperationId(), confirmation })}
      onDone={() => { modal.finish(); if (returning) notify('已退回待建任务'); }} />);
  }
  const statusFields = <><Field label="当前执行状态">{canStatus ? <select value={status} onChange={(event) => { const next = v2StatusSchema.parse(event.target.value); changeStatus(next); if (self && next !== status) setCategoryId(data.categories.find((row) => row.status === next && row.isDefault)?.id ?? ''); }}>{v2StatusSchema.options.map((value) => <option key={value} value={value}>{v2StatusLabels[value]}</option>)}</select> : <StatusBadge status={task.status} />}</Field>
    {self && draft.executorId === user.id && <Field label="个人分类"><select value={categoryId} onChange={(event) => { const row = data.categories.find((item) => item.id === event.target.value); if (row) { setCategoryId(row.id); changeStatus(row.status); } }}>{data.categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></Field>}</>;
  const reminderExecutor = task.kind === 'private' ? user.displayName : data.accounts.find((account) => account.id === draft.executorId && !account.disabled)?.displayName;
  const reminderButton = canStatus && status !== 'completed' && <TaskReminderButton plan={reminder} next={nextReminder} executor={reminderExecutor}
    pending={reminderChanged} removing={reminderChanged && !reminder} onChange={setReminder} />;
  const reminderNotice = status === 'completed' && task.status !== 'completed' && (nextReminder !== null || storedReminder?.nextAt)
    ? '保存后停止提醒。'
    : status !== 'completed' && nextReminder !== null && draft.executorId !== task.executorId && reminderExecutor
      ? `保存后，后续提醒将发给${reminderExecutor}。` : undefined;
  return <ModalPage title={canStatus ? '编辑任务' : '任务详情'} className="v2-task-editor" wide={task.kind === 'project'} busy={action.busy} dirty={dirty} actions={<>
    {canDelete && <button className="v2-danger" disabled={action.busy || stale} onClick={() => leaveTask('delete')}>删除任务</button>}
    {canDelete && task.kind === 'project' && task.status === 'not_started' && <button
      disabled={action.busy || stale || dirty} title={dirty ? '请先保存修改或重新打开任务' : undefined}
      onClick={() => leaveTask('return_to_backlog')}>退回待建</button>}
    {canStatus && <button className="nt-primary" type="submit" form={formId} disabled={action.busy || stale || !dirty}>保存</button>}
  </>}>
    <WorkspaceRefreshNotice />
    {stale && <p className="v2-error" role="alert">任务已更新或删除。已保留你的输入，请关闭后重新打开核对。</p>}
    <div className="v2-task-meta"><span>{task.kind === 'private' ? '个人 · 仅自己可见' : `项目：${project?.name ?? '项目'}`} · 创建人：{data.accounts.find((row) => row.id === task.creatorId)?.displayName ?? (self ? user.displayName : '历史成员')}</span><button className="nt-link" onClick={() => modal.push(<TaskHistory taskId={task.id} />)}>操作历史</button></div>
    <form id={formId} onSubmit={(event) => { event.preventDefault(); submit(); }}><fieldset disabled={action.busy || stale}>
      <div className="v2-editor-basics">
      {task.kind === 'project' && manage ? <TaskFields value={draft} onChange={setDraft} data={data} selfId={user.id} showArrangement={false} originalMilestoneId={task.milestoneId} remarkActions={reminderButton} remarkNotice={reminderNotice}>{statusFields}</TaskFields> : task.kind === 'private' ? <div className="v2-fields"><Field label="任务名称" full><input required maxLength={200} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></Field><PriorityField value={draft.priority} onChange={(priority) => setDraft({ ...draft, priority })} />{statusFields}</div> : <><dl className="v2-facts"><dt>任务名称</dt><dd>{task.title}</dd><dt>执行人</dt><dd>{data.accounts.find((row) => row.id === task.executorId)?.displayName ?? '历史成员'}</dd><dt>优先级</dt><dd>{task.priority}</dd></dl><div className="v2-fields">{statusFields}<Field label="关联里程碑" full><input readOnly value={data.milestones.find((row) => row.id === task.milestoneId)?.title ?? '不关联里程碑'} /></Field></div></>}
      {(task.kind === 'private' || !manage) && <TaskRemark value={draft.remark ?? ''} readOnly={!canStatus} actions={reminderButton} notice={reminderNotice} onChange={(remark) => setDraft({ ...draft, remark })} />}
      </div>
      {task.kind === 'project' && <><TaskArrangements requireEstimates={arrangementsChanged} retainedLabels={data.planningLabels.filter((row) => row.taskId === task.id)} carriedPeriods={data.arrangements.filter((row) => row.taskId === task.id && row.carriedFromPeriodId).map((row) => row.periodId)} value={arrangements} onChange={setArrangements} periods={data.periods} canSchedule={manage} canEstimate={canStatus} />{status === 'completed' && <CompletionTime value={completion} onChange={setCompletion} disabled={!canStatus}><TaskResultFields value={completion} onChange={setCompletion} required={requireResults} disabled={!canStatus} /></CompletionTime>}</>}
      {task.kind === 'private' && status === 'completed' && <CompletionTime value={completion} onChange={setCompletion} disabled={!canStatus} />}
      <Feedback error={action.error} />
    </fieldset></form>
  </ModalPage>;
}

/** 不可变事件显示当时结果及实际操作者，不拿现值回填历史。 */
export function TaskHistory({ taskId }: { taskId: string }) {
  const query = useQuery({ queryKey: ['v2', 'history', taskId], queryFn: () => readHistory(taskId) });
  const modal = useModal();
  const source = query.data?.[0]?.sourceTaskId;
  return <ModalPage title="任务历史">
    {source && <button className="nt-link" onClick={() => modal.push(<TaskHistory taskId={source} />)}>查看原任务历史</button>}
    {query.isPending ? <p>正在读取…</p> : query.error ? <Feedback error={query.error.message} /> : <ol className="v2-history">{query.data?.slice().reverse().map((event) => <li key={event.id}><strong>{event.snapshot.title}</strong><p>{new Date(event.occurredAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })} · {event.actorId === null ? '系统' : event.actorName ?? '历史操作者'} · {event.action === 'arrangement_carried' ? '上期未完成，自动追加排期' : event.action === 'completion_corrected' ? '修正开始完成时间' : event.action === 'migrated' ? '迁移保留，早期事实可能不完整' : event.action === 'returned_to_backlog' ? '退回待建' : event.action === 'deleted' ? '删除任务' : v2StatusLabels[event.snapshot.status]}</p>{event.snapshot.startedAt && <p>开始时间：{new Date(event.snapshot.startedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</p>}{event.snapshot.completedAt && <p>完成时间：{new Date(event.snapshot.completedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</p>}{event.planningChanges?.map((change) => <p key={change.periodId}>{change.startOn} ～ {change.endOn}：{change.before === null ? '未确认' : change.before ? '计划外' : '未标记'} → {change.after ? '计划外' : '未标记'}</p>)}<small>执行人：{event.executorName ?? '历史姓名不可还原'}</small>{event.snapshot.kind === 'project' && (event.snapshot.actualDays != null || event.snapshot.aiContribution != null) && <p>累计实际投入：{event.snapshot.actualDays ?? '未填写'} 人天 · AI贡献率：{event.snapshot.aiContribution ? v2AiContributionLabels[event.snapshot.aiContribution] : '未填写'}</p>}</li>)}</ol>}</ModalPage>;
}
