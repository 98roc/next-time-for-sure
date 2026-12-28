import { ProjectNavigationProvider } from './project-navigation';
import { ThemeButton } from './theme-button';
import { MessagesButton } from './messages';
import { Avatar } from '../layout/portraits';
import { Icon } from '../layout/icon';
import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import type { Identity } from '@ntfs/contracts';
import { WorkspaceProvider, useWorkspace } from './workspace';
import { ModalProvider } from './modal';
import { NavigationGuard } from './navigation-guard';
import { MilestonePageSwitch } from './milestone-navigation';
import './base.css';
import './my-work.css';
import './project.css';
import './weekly.css';
import './components.css';
import './adaptations.css';
import './shell.css';
import './sorting.css';
import './project-heading.css';
import './workspace-design.css';

const navigation = [
  { to: '/personal', label: '我的工作' },
  { to: '/weekly-plans', label: '周报与周计划' },
  { to: '/work', label: '项目' },
  { to: '/organization', label: '团队管理' },
  { to: '/accounts', label: '账号管理' },
];

/** 各业务入口共用外层布局和身份行为，页面内部保留各自业务版式。 */
export function V2Shell({ user }: { user: Identity }) { return <WorkspaceProvider user={user}><Frame /></WorkspaceProvider>; }

/** 根容器包住模态层以共享原型变量，业务数据由同一个工作区提供。 */
function Frame() {
  const { data, user } = useWorkspace();
  const location = useLocation(), path = location.pathname;
  const variant = path === '/personal' ? 'personal' : path === '/weekly-plans' ? 'weekly' : 'project';
  const id = variant === 'personal' ? 'ntfs-my-work' : variant === 'weekly' ? 'ntfs-weekly-demo' : 'nt-project';
  const pageClass = variant === 'weekly' ? 'w-app' : variant === 'project' ? 'nt-app' : '';
  const pageLabel = navigation.find((link) => link.to === path || (link.to === '/organization' && path.startsWith('/organization/')))?.label ?? '工作空间';
  // 业务区域切换重置外层弹窗；总览由页面切换器暂停来源弹窗，保留返回所需状态。
  return <div id={id} className="v2-scope"><NavigationGuard><ProjectNavigationProvider key={JSON.stringify([user.id, data.team?.id])}><ModalProvider key={`${path}:${data.team?.id ?? ''}`}>
    <div className="v2-frame">
      <Sidebar />
      <div className="v2-body">
        <main key={`${path}:${data.team?.id ?? ''}`} className="v2-main" aria-label={pageLabel}>
          <div className={`v2-page ${pageClass}`}><MilestonePageSwitch><Outlet /></MilestonePageSwitch></div>
        </main>
      </div>
    </div>
  </ModalProvider></ProjectNavigationProvider></NavigationGuard></div>;
}

/** 完全没有管理权限时隐藏入口，权限校验仍由服务端执行。 */
function Sidebar() {
  const { user, data } = useWorkspace();
  const [expanded, setExpanded] = useState(false);
  const close = () => setExpanded(false);
  const links = (user.isSuperAdmin ? [navigation[0], navigation[1], navigation[2], navigation[4], navigation[3]] : navigation.slice(0, 4))
    .filter((link) => link !== undefined && (link.to !== '/organization' || user.isSuperAdmin || data.teamLeader));
  return <>{expanded && <button type="button" className="rail-mask" aria-label="关闭导航" onClick={close} />}
    <aside id="v2-sidebar" className={`v2-sidebar${expanded ? ' expanded' : ''}`}
      onKeyDown={(event) => { if (event.key === 'Escape') close(); }}
      onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close(); }}>
    <div className="v2-brand" title="下次一定"><img width="40" height="34" src="/favicon.svg" alt="下次一定" /><span className="v2-brand-text">下次一定</span></div>
    <button type="button" className="v2-sidebar-toggle" aria-label={expanded ? '收起侧边栏' : '展开侧边栏'} aria-expanded={expanded} aria-controls="v2-sidebar" onClick={() => setExpanded(!expanded)}>
      <Icon name={expanded ? 'left' : 'right'} size={15} />
    </button>
    <nav aria-label="主导航">{links.map((link) => {
      if (!link) return null;
      const index = navigation.findIndex((entry) => entry.to === link.to);
      const className = (active: boolean) => `v2-nav-item${active ? ' is-current' : ''}`;
      const content = <><NavigationIcon index={index} /><span className="v2-nav-label">{link.label}</span></>;
      return <NavLink onClick={close} key={link.to} to={link.to} aria-label={link.label} title={link.label} className={({ isActive }) => className(isActive)}>{content}</NavLink>;
    })}</nav>
    <div className="v2-topbar-actions"><ThemeButton /><MessagesButton /></div>
    <NavLink onClick={close} to="/account" className="v2-account" title={`${user.displayName}，账号与安全`} aria-label={`${user.displayName}，账号与安全`}><Avatar size={34} account={data.accounts.find((account) => account.id === user.id) ?? user} /><span className="v2-account-info"><span title={user.displayName}>{user.displayName}</span><small>{user.isSuperAdmin ? '系统管理员' : data.teamLeader ? '团队负责人' : '账号与安全'}</small></span></NavLink>
  </aside></>;
}

/** 导航沿用原型的线性图标，不依赖不同系统的字形符号。 */
function NavigationIcon({ index }: { index: number }) {
  if (index === 4) return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="8" cy="7" r="4" /><path d="M2 21v-3a6 6 0 0 1 9-5" /><circle cx="17" cy="17" r="3" /><path d="M17 12v2m0 6v2m5-5h-2m-6 0h-2m8.5-3.5-1.4 1.4m-4.2 4.2-1.4 1.4m7 0-1.4-1.4m-4.2-4.2-1.4-1.4" /></svg>;
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{index === 0 ? <><rect x="3" y="3" width="7" height="9" rx="1" /><rect x="14" y="3" width="7" height="5" rx="1" /><rect x="14" y="12" width="7" height="9" rx="1" /><rect x="3" y="16" width="7" height="5" rx="1" /></> : index === 1 ? <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 11h18M8 15h.01M12 15h.01M16 15h.01M8 18h.01M12 18h.01" /></> : index === 2 ? <><path d="m6 14 1.5-4h14l-3 10H3V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2" /></> : <><circle cx="9" cy="8" r="4" /><path d="M17 4a4 4 0 0 1 0 8M3 21v-2a6 6 0 0 1 12 0v2M21 21v-2a6 6 0 0 0-4-5.65" /></>}</svg>;
}
