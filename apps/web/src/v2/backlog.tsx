import { useProjectSort } from './project-sort';
import { useId, useState } from 'react';
import type { V2Backlog } from '@ntfs/contracts';
import { createOperationId } from '../identity/operation-id';
import { useWorkspace } from './workspace';
import { ModalPage, useModal } from './modal';
import { Feedback, Field, useAction } from './controls';
import { PriorityField } from './task-fields';
import { TaskCreate } from './task-create';
import { Confirmation } from './confirmation';
import { TaskHistory } from './task-editor';
import { TaskRemark } from './task-remark';
import './backlog.css';

/** 直接新增不要求安排权限，项目成员沿用待建页签的贡献权限。 */
export function AddBacklog({ projectId, className = 'nt-link' }: { projectId: string; className?: string }) {
  const { data } = useWorkspace(), modal = useModal();
  const project = data.projects.find((item) => item.id === projectId);
  if (!project || project.canContribute === false) return null;
  return <button className={className} onClick={() => modal.push(<BacklogForm projectId={projectId} />)}>＋ 新增待建任务</button>;
}

/** 从周报发起时，转换成功后结束本次待建流程，取消仍按原层级返回。 */
type WeeklyPlan = { periodId: string; onDone: () => void };

/** 快捷安排和待建页签使用同一个创建表单。 */
function ConvertBacklog({ row, weeklyPlan }: { row: V2Backlog; weeklyPlan?: WeeklyPlan | undefined }) {
  const modal = useModal();
  return <button className="nt-link v2-convert" onClick={() => modal.push(<TaskCreate projectId={row.projectId} backlog={row} {...weeklyPlan} />)}>转为任务</button>;
}

/** 待建列表只展示事项、优先级和创建人，不保留旧需求审批字段。 */
export function BacklogList({ projectId }: { projectId: string }) {
  const { data } = useWorkspace(), modal = useModal(), project = data.projects.find((row) => row.id === projectId);
  const rows = data.backlog.filter((row) => row.projectId === projectId);
  const sort = useProjectSort(rows.map((row) => row.id), 'backlog', projectId);
  const ordered = sort.ids.flatMap((id) => rows.filter((row) => row.id === id));
  return <div ref={sort.root}><div className="nt-tools"><span className="nt-muted">待建任务 · {rows.length}</span><div className="nt-row">{sort.reset}<AddBacklog projectId={projectId} className="nt-primary" /></div></div>{sort.feedback}<div className="nt-project nt-scroll" {...sort.listProps}><table className="nt-table"><thead><tr><th>名称</th><th>优先级</th><th>创建人</th><th>操作</th></tr></thead><tbody>{ordered.map((row) => <tr key={row.id} {...sort.rowProps(row.id)}><td>{sort.handle(row.id, row.title)}<button className="nt-link" onClick={() => modal.push(<BacklogForm projectId={projectId} backlog={row} />)}>{row.title}</button></td><td>{row.priority}</td><td>{data.accounts.find((account) => account.id === row.creatorId)?.displayName ?? '历史成员'}</td><td>{project?.canCreate && <ConvertBacklog row={row} />}</td></tr>)}</tbody></table>{!rows.length && <div className="nt-empty">暂无待建任务</div>}</div></div>;
}

/** 周报按需打开项目待建列表，两个转换入口都在成功后返回周报。 */
export function WeeklyBacklog({ projectId, planPeriodId }: { projectId: string; planPeriodId: string }) {
  const { data } = useWorkspace(), modal = useModal();
  const project = data.projects.find((item) => item.id === projectId);
  return <ModalPage title="待建任务" subtitle={project?.name ?? ''} compact hideCloseAction className="v2-weekly-backlog">
    {project ? <BacklogSummary projectId={projectId} weeklyPlan={{ periodId: planPeriodId, onDone: modal.finish }} /> : <p role="alert">项目已不可用</p>}
  </ModalPage>;
}

/** 待建按项目共享顺序。周计划只提供转正时的默认排期，不按周过滤待建。 */
export function BacklogSummary({ projectId, detail = false, weeklyPlan }: { projectId: string; detail?: boolean; weeklyPlan?: WeeklyPlan }) {
  const { data } = useWorkspace(), modal = useModal();
  const project = data.projects.find((item) => item.id === projectId);
  const rows = data.backlog.filter((row) => row.projectId === projectId);
  const sort = useProjectSort(rows.map((row) => row.id), 'backlog', projectId);
  if (!project || (!rows.length && !weeklyPlan)) return null;
  const byId = new Map(rows.map((row) => [row.id, row]));
  return <div ref={sort.root} className={detail ? 'v2-backlog-preview' : undefined}>
    <div className="v2-section-heading">
      {weeklyPlan ? <AddBacklog projectId={projectId} className="w-button" /> : <h4>待建任务 · {rows.length}</h4>}
      {sort.reset}
    </div>
    {!rows.length && <p className="w-empty">暂无待建任务</p>}
    {sort.feedback}
    <div className="v2-backlog-rows" {...sort.listProps}>{sort.ids.map((id) => {
      const row = byId.get(id);
      if (!row) return null;
      return <div className="nt-backlog" key={row.id} {...sort.rowProps(row.id)}>
        {sort.handle(row.id, row.title)}
        <button className="nt-link v2-backlog-title" onClick={() => modal.push(<BacklogForm projectId={projectId} backlog={row} weeklyPlan={weeklyPlan} />)}>{row.title}</button>
        <span className="nt-prio" title="优先级">P{row.priority}</span>
        {project.canCreate && <ConvertBacklog row={row} weeklyPlan={weeklyPlan} />}
      </div>;
    })}</div>
  </div>;
}

/** 创建人可以维护自己提出的事项，项目管理者可以维护项目内全部待建。 */
export function BacklogForm({ projectId, backlog, weeklyPlan }: { projectId: string; backlog?: V2Backlog; weeklyPlan?: WeeklyPlan | undefined }) {
  const { data, user, run } = useWorkspace(), modal = useModal(), action = useAction(), formId = useId();
  const project = data.projects.find((row) => row.id === projectId), editable = project?.canContribute !== false && (!backlog || backlog.creatorId === user.id || project?.canManage);
  const [title, setTitle] = useState(backlog?.title ?? ''), [priority, setPriority] = useState(backlog?.priority ?? 3);
  const source = backlog?.sourceTaskId;
  return <ModalPage title={backlog ? '待建任务' : '新增待建任务'} dirty={title !== (backlog?.title ?? '') || priority !== (backlog?.priority ?? 3)} busy={action.busy} actions={<>
    {backlog && editable && <button className="v2-danger" disabled={action.busy} onClick={() => modal.push(<Confirmation label="删除待建任务" danger intent={{ action: 'delete_backlog', backlogId: backlog.id, version: backlog.version }} onConfirm={(confirmation) => run('projects', { action: 'delete_backlog', backlogId: backlog.id, version: backlog.version, operationId: createOperationId(), confirmation })} onDone={modal.finish} />)}>删除待建任务</button>}
    {backlog && project?.canCreate && <button onClick={() => modal.push(<TaskCreate projectId={projectId} backlog={{ ...backlog, title, priority }} {...(weeklyPlan ?? { onDone: modal.finish })} />)}>转为任务</button>}
    {editable && <button className="nt-primary" form={formId} type="submit" disabled={action.busy}>保存</button>}
  </>}><p className="v2-context">项目：{project?.name} · 创建人：{backlog ? data.accounts.find((row) => row.id === backlog.creatorId)?.displayName ?? '历史成员' : user.displayName}</p>
  {source && <TaskRemark value={backlog?.remark ?? ''} readOnly
    actions={<button type="button" className="nt-link" onClick={() => modal.push(<TaskHistory taskId={source} />)}>原任务历史</button>} />}
  <form id={formId} onSubmit={(event) => { event.preventDefault(); void action.act(async () => { await run('projects', backlog ? { action: 'edit_backlog', operationId: createOperationId(), backlogId: backlog.id, version: backlog.version, title, priority } : { action: 'create_backlog', operationId: createOperationId(), projectId, title, priority }); modal.finish(); }); }}><fieldset disabled={action.busy || !editable}><div className="v2-fields"><Field label="事项名称" full><input required maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} /></Field><PriorityField value={priority} onChange={setPriority} /></div></fieldset><Feedback error={action.error} /></form></ModalPage>;
}
