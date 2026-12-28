import { useId, useState } from 'react';
import { projectRoleSchema, v2TeamCommandSchema, type V2Workspace } from '@ntfs/contracts';
import { createOperationId } from '../identity/operation-id';
import { useWorkspace } from './workspace';
import { ModalPage, useModal } from './modal';
import { Feedback, Field, useAction } from './controls';
import { readMemberImpact } from './api';
import { TaskEditor } from './task-editor';

const roles = { project_manager: '项目经理', project_lead: '项目研发负责人', developer: '研发人员' };
type Project = V2Workspace['projects'][number];

type Blockers = Awaited<ReturnType<typeof readMemberImpact>>['blockers'];

/** 团队列表和项目详情共享维护入口。任务排期权限不能用于修改项目及其成员。 */
export function ProjectSettingsButton({ project }: { project: Project }) {
  const { data } = useWorkspace(), modal = useModal();
  if (!data.teamLeader || data.team?.id !== project.teamId) return null;
  return <button type="button" onClick={() => modal.open(<ProjectForm project={project} />)}>
    <span aria-hidden="true">⚙︎ </span>项目设置
  </button>;
}

/** 保存整份成员集合，搜索不会丢掉隐藏行，多种负责人角色允许多人兼任。 */
export function ProjectForm({ project }: { project?: Project }) {
  const { data, run } = useWorkspace(), modal = useModal(), action = useAction(), formId = useId();
  const [name, setName] = useState(project?.name ?? ''), [members, setMembers] = useState<Project['members']>(project?.members ?? []), [search, setSearch] = useState('');
  const [blockers, setBlockers] = useState<Blockers>([]);
  const visible = data.accounts.filter((row) => row.teamId === data.team?.id && `${row.displayName} ${row.loginName}`.includes(search));
  const dirty = name !== (project?.name ?? '') || JSON.stringify(members) !== JSON.stringify(project?.members ?? []);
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
      ? { action: 'update_project', operationId, projectId: project.id, version: project.version, name, members }
      : { action: 'create_project', operationId, name, members });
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
    actions={<button className="nt-primary" form={formId} type="submit" disabled={action.busy}>保存</button>}>
    <form id={formId} onSubmit={(event) => { event.preventDefault(); void action.act(save); }}>
      <fieldset disabled={action.busy}>
        <Field label="项目名称">
          <input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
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
