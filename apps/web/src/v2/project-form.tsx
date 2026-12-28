import { PatternPicker } from '../layout/portraits';
import { useId, useState } from 'react';
import { projectRoleSchema, v2TeamCommandSchema, type V2Workspace } from '@ntfs/contracts';
import { createOperationId } from '../identity/operation-id';
import { useWorkspace } from './workspace';
import { ModalPage, useModal } from './modal';
import { Feedback, Field, useAction } from './controls';
import { readMemberImpact } from './api';
import { useMoreMenu } from './use-more-menu';
import { Confirmation } from './confirmation';
import { TaskEditor } from './task-editor';

const roles = { project_manager: '项目经理', project_lead: '项目研发负责人', developer: '研发人员' };
type Project = V2Workspace['projects'][number];

type Blockers = Awaited<ReturnType<typeof readMemberImpact>>['blockers'];

/** 团队列表和项目详情共享维护入口。任务排期权限不能用于修改项目及其成员。 */
export function ProjectSettingsButton({ project }: { project: Project }) {
  const { data } = useWorkspace(), modal = useModal();
  if (!data.teamLeader || data.team?.id !== project.teamId) return null;
  if (project.archivedOn) return <LifecycleButton project={project} change="restore" />;
  return <button type="button" onClick={() => modal.open(<ProjectForm project={project} />)}>
    <span aria-hidden="true">⚙︎ </span>项目设置
  </button>;
}

/** 恢复可直接从列表发起，设置内的操作沿用同一个弹窗栈，取消时回到设置。 */
function LifecycleButton({ project, change, onPreview }: { project: Project; change: 'archive' | 'restore' | 'delete'; onPreview?: () => void }) {
  const modal = useModal(), { run, notify } = useWorkspace();
  const label = { archive: '归档项目', restore: '恢复项目', delete: '删除项目' }[change];
  const intent = { action: 'project_lifecycle' as const, projectId: project.id, version: project.version, change };
  function preview() {
    onPreview?.();
    const content = <Confirmation label={label} danger={change === 'delete'} intent={intent}
      onConfirm={async (confirmation) => {
        await run('team', { ...intent, operationId: createOperationId(), confirmation });
        notify({ archive: '项目已归档', restore: '项目已恢复', delete: '项目已删除' }[change]);
      }} {...(change === 'restore' ? {} : { onDone: modal.finish })} />;
    if (change === 'restore') modal.open(content);
    else modal.push(content);
  }
  return <button type="button" className={change === 'delete' ? 'v2-danger' : undefined} onClick={preview}>{label}</button>;
}

/** 仅空项目显示删除，正式任务即使已完成也必须保留项目。 */
function ProjectLifecycle({ project, disabled }: { project: Project; disabled: boolean }) {
  const { data } = useWorkspace();
  const menu = useMoreMenu();
  const empty = ![data.tasks, data.backlog, data.milestones].some((rows) => rows.some((row) => row.projectId === project.id));
  return <div className="v2-project-lifecycle" ref={menu.root} onBlur={menu.onBlur} onKeyDown={menu.onKeyDown}>
    <button ref={menu.trigger} type="button" className="v2-more" disabled={disabled} aria-expanded={menu.open}
      aria-label="项目操作" title={disabled ? '请先保存项目设置' : '项目操作'} onClick={menu.toggle}>⋯</button>
    {menu.open && !disabled && <div className="v2-order-popover">
      <LifecycleButton project={project} change="archive" onPreview={menu.closeAndFocus} />
      {empty && <LifecycleButton project={project} change="delete" onPreview={menu.closeAndFocus} />}
    </div>}
  </div>;
}

/** 保存整份成员集合，搜索不会丢掉隐藏行，多种负责人角色允许多人兼任。 */
export function ProjectForm({ project }: { project?: Project }) {
  const { data, run } = useWorkspace(), modal = useModal(), action = useAction(), formId = useId();
  const [icon, setIcon] = useState(project?.icon ?? null);
  const [name, setName] = useState(project?.name ?? ''), [members, setMembers] = useState<Project['members']>(project?.members ?? []), [search, setSearch] = useState('');
  const [blockers, setBlockers] = useState<Blockers>([]);
  const visible = data.accounts.filter((row) => row.teamId === data.team?.id && `${row.displayName} ${row.loginName}`.includes(search));
  const dirty = icon !== (project?.icon ?? null) || name !== (project?.name ?? '') || JSON.stringify(members) !== JSON.stringify(project?.members ?? []);
  const selectable = visible.filter((row) => !row.disabled);
  const selected = (id: string) => members.find((row) => row.accountId === id);

  // 勾选角色同时加入项目，移除最后一个角色时退出项目，保存前统一检查影响。
  function toggle(id: string, role: keyof typeof roles, checked: boolean) {
    setMembers((previous) => {
      const current = previous.find((row) => row.accountId === id)?.roles ?? [];
      const next = checked ? [...new Set([...current, role])] : current.filter((value) => value !== role);
      const others = previous.filter((row) => row.accountId !== id);
      return next.length ? [...others, { accountId: id, roles: next }] : others;
    });
    setBlockers([]);
  }

  function selectMembers(ids: string[], checked: boolean) {
    setMembers((previous) => {
      if (!checked) return previous.filter((row) => !ids.includes(row.accountId));
      const added = ids.filter((id) => !previous.some((row) => row.accountId === id));
      return [...previous, ...added.map((accountId) => ({ accountId, roles: [projectRoleSchema.enum.developer] }))];
    });
    setBlockers([]);
  }

  /** 使用打开时的版本核对移出影响。冲突及阻塞均保留当前输入，最终由后端事务重新检查。 */
  async function save() {
    const operationId = createOperationId();
    const parsed = v2TeamCommandSchema.safeParse(project
      ? { action: 'update_project', operationId, projectId: project.id, version: project.version, name, icon, members }
      : { action: 'create_project', operationId, name, icon, members });
    if (!parsed.success) throw new Error('请填写项目名称并选择成员；每名成员至少具有一种角色。');

    if (project) {
      const impact = await readMemberImpact({ projectId: project.id, version: project.version, members }, project.teamId);
      setBlockers(impact.blockers);
      if (impact.blockers.length) throw new Error('请先处理下方阻塞项，再保存成员配置。');
    }

    await run('team', parsed.data);
    modal.finish();
  }

  const title = project ? '项目设置' : '新增项目';
  return <ModalPage title={title} dirty={dirty} busy={action.busy} wide
    className="v2-project-settings" headerActions={project && <ProjectLifecycle project={project} disabled={dirty || action.busy} />}
    actions={<button className="nt-primary" form={formId} type="submit" disabled={action.busy}>保存</button>}>
    <form id={formId} onSubmit={(event) => { event.preventDefault(); void action.act(save); }}>
      <fieldset disabled={action.busy}>
        <Field label="项目名称">
          <input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <div className="v2-field">
          <div className="picker-icon-heading">项目图标
            <button type="button" aria-pressed={icon === null} onClick={() => setIcon(null)}>{icon === null ? '✓ 自动分配' : '恢复自动分配'}</button>
          </div>
          <PatternPicker kind="icon" value={icon} onChange={setIcon} />
        </div>
        <div className="nt-row nt-between v2-member-heading">
          <strong>项目成员 · {members.length} 人</strong>
          <input type="search" aria-label="搜索成员" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索账号或姓名" />
        </div>
        <p className="v2-context">项目经理和项目研发负责人各至少一人，可兼任。勾选角色会自动加入项目。</p>
        <div className="nt-scroll"><table className="nt-table v2-project-members">
          <thead><tr>
            <th><input type="checkbox" aria-label="全选当前可用成员"
              checked={selectable.length > 0 && selectable.every((row) => selected(row.id))}
              onChange={(event) => selectMembers(selectable.map((row) => row.id), event.target.checked)} /></th>
            <th>成员</th>
            {projectRoleSchema.options.map((role) => <th key={role}>{roles[role]}</th>)}
          </tr></thead>
          <tbody>{visible.map((account) => {
            const member = selected(account.id);
            const original = project?.members.find((row) => row.accountId === account.id);

            // 已停用成员允许保留原角色或移出，禁止新增成员身份和角色。
            return <tr key={account.id}>
              <td><input type="checkbox" aria-label={`${account.displayName}：加入项目`} checked={Boolean(member)}
                disabled={account.disabled && !original} onChange={(event) => selectMembers([account.id], event.target.checked)} /></td>
              <td>{account.displayName}<small className="v2-option-note">{account.loginName}{account.disabled ? ' · 已停用' : ''}</small></td>
              {projectRoleSchema.options.map((role) => <td key={role}>
                <input type="checkbox" aria-label={`${account.displayName}：${roles[role]}`} checked={member?.roles.includes(role) ?? false}
                  disabled={account.disabled && !original?.roles.includes(role)} onChange={(event) => toggle(account.id, role, event.target.checked)} />
              </td>)}
            </tr>;
          })}
          {!visible.length && <tr><td colSpan={2 + projectRoleSchema.options.length}>
            {search ? '未找到匹配的成员' : '暂无可选成员'}
          </td></tr>}
          </tbody>
        </table></div>
        <Feedback error={action.error} />
        {blockers.length > 0 && <section className="v2-blockers"><h3>移出前需要处理</h3>
          <ul>{blockers.map((row) => {
            const task = row.kind === 'task' && data.tasks.find((item) => item.id === row.id);
            return <li key={`${row.kind}:${row.id}`}>
              {row.accountId && `${data.accounts.find((item) => item.id === row.accountId)?.displayName ?? '成员'}：`}
              {task ? <button type="button" className="nt-link" onClick={() => modal.push(<TaskEditor task={task} />)}>{row.title}</button> : row.title}
            </li>;
          })}</ul>
        </section>}
      </fieldset>
    </form>
  </ModalPage>;
}
