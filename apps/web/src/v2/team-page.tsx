import { DeskHeading } from '../layout/desk-heading';
import { Avatar, ProjectMark } from '../layout/portraits';
import { Icon } from '../layout/icon';
import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useWorkspace } from './workspace';
import { ModalPage, useModal } from './modal';
import { AccountForm } from './member-form';
import { ProjectForm, ProjectSettingsButton } from './project-form';
import { TeamMessages } from './team-messages';

/** 团队管理仅成员和项目两页签，首页标语在管理入口维护。 */
export function TeamPageV2() {
  const { data, user, selectTeam } = useWorkspace(), modal = useModal(), [tab, setTab] = useState<'members' | 'projects'>('members'), [search, setSearch] = useState(''), [status, setStatus] = useState('all');
  if (!data.teamLeader || !data.team) return <Navigate to="/personal" replace />;
  const team = data.team;
  const accounts = data.accounts.filter((row) => row.teamId === team.id && `${row.loginName} ${row.displayName}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()) && (status === 'all' || row.disabled === (status === 'disabled')));
  const name = (id: string) => data.accounts.find((row) => row.id === id)?.displayName ?? '历史成员';
  return <><DeskHeading kind="team" title="团队管理">
      {user.isSuperAdmin && <Link className="nt-link" to="/organization">← 返回团队列表</Link>}
      <span className="team-name">{team.name}</span> · {data.accounts.filter((account) => account.teamId === team.id).length} 名成员 · {data.projects.filter((row) => !row.archivedOn).length} 个进行中项目
    </DeskHeading>
    <div className="desk-team-tools"><div className="nt-tabs"><button aria-pressed={tab === 'members'} onClick={() => { setTab('members'); setSearch(''); }}>成员</button><button aria-pressed={tab === 'projects'} onClick={() => { setTab('projects'); setSearch(''); }}>项目</button></div>
    <button className="nt-quiet" onClick={() => modal.open(<TeamMessages />)}><Icon name="msg" />首页标语</button>
    <div className="nt-row">{tab === 'members' ? <button className="nt-primary" onClick={() => modal.open(<AddMember />)}><Icon name="plus" />新增成员</button> : <button className="nt-primary" onClick={() => modal.open(<ProjectForm />)}><Icon name="plus" />新增项目</button>}</div>
    </div>
    <div className="desk-team-table"><div className="nt-tools"><div className="nt-row"><input aria-label="搜索" placeholder={tab === 'members' ? '账号或姓名' : '项目名称'} value={search} onChange={(event) => setSearch(event.target.value)} />{tab === 'members' && <select aria-label="账号状态" value={status} onChange={(event) => setStatus(event.target.value)}><option value="all">全部状态</option><option value="enabled">已启用</option><option value="disabled">已停用</option></select>}</div></div>
    <div className="nt-project nt-scroll">{tab === 'members' ? <table className="nt-table"><thead><tr><th>姓名</th><th>账号</th><th>状态</th><th>操作</th></tr></thead><tbody>{accounts.map((account) => <tr key={account.id}><td><span className="desk-person"><Avatar account={account} size={34} />{account.displayName}</span>{account.id === team.leaderId && <small className="v2-option-note">团队负责人</small>}</td><td>{account.loginName}</td><td><span className={account.disabled ? 'desk-off' : 'desk-enabled'}>{account.disabled ? '已停用' : '已启用'}</span></td><td>{account.id === user.id && '当前账号'}{account.id !== user.id && (user.isSuperAdmin || !account.isSuperAdmin) && <div className="nt-row"><button onClick={() => modal.open(<AccountForm action="reset_password" user={user} accounts={data.accounts} teams={[team]} accountId={account.id} />)}>重置密码</button><button onClick={() => modal.open(<AccountForm action="set_disabled" user={user} accounts={data.accounts} teams={[team]} accountId={account.id} />)}>{account.disabled ? '启用' : '停用'}</button></div>}</td></tr>)}</tbody></table> : <table className="nt-table"><thead><tr><th>项目名称</th><th>项目经理</th><th>项目研发负责人</th><th>成员数量</th><th>操作</th></tr></thead><tbody>{data.projects.filter((row) => row.name.includes(search)).map((project) => <tr key={project.id}><td><ProjectMark project={project} /> {project.name}{project.archivedOn && <small className="v2-option-note">已归档</small>}</td><td>{project.members.filter((row) => row.roles.includes('project_manager')).map((row) => name(row.accountId)).join('、')}</td><td>{project.members.filter((row) => row.roles.includes('project_lead')).map((row) => name(row.accountId)).join('、')}</td><td>{project.members.length}</td><td><div className="nt-row"><ProjectSettingsButton project={project} /><Link onClick={() => selectTeam(team.id)} to={`/work?project=${project.id}&tab=tasks`}>进入项目 →</Link></div></td></tr>)}</tbody></table>}</div></div>
  </>;
}

/** 新增成员入口集中选择创建账号或关联已有账号，避免并列重复入口。 */
function AddMember() {
  const { data, user } = useWorkspace(), modal = useModal(), team = data.team;
  return <ModalPage title="新增成员"><p className="v2-context">创建新账号，或将已有的可用账号加入本团队。</p><div className="nt-row">{team && <><button onClick={() => modal.push(<AccountForm action="create_member" user={user} accounts={data.accounts} teams={[team]} teamId={team.id} />)}>创建成员账号</button><button onClick={() => modal.push(<AccountForm action="link_member" user={user} accounts={data.accounts} teams={[team]} teamId={team.id} />)}>添加已有账号</button></>}</div></ModalPage>;
}
