import { ProjectMark } from '../layout/portraits';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useWorkspace } from './workspace';

export type ProjectEntry = { source: 'weekly' | 'overview'; anchor: string; save: (link: HTMLAnchorElement) => void };

/** 可见项目共用详情入口；使用站内导航，保留未保存修改的离开保护。 */
export function ProjectLink({ projectId, entry }: { projectId: string; entry?: ProjectEntry | undefined }) {
  const { data } = useWorkspace();
  const project = data.projects.find((row) => row.id === projectId);
  if (!project) return null;
  return <Link className="v2-project-link" data-project-anchor={entry?.anchor} state={entry ? { projectSource: entry.source } : null}
    onClick={(event) => {
      if (entry && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) entry.save(event.currentTarget);
    }} to={`/work?${new URLSearchParams({ project: projectId, tab: 'tasks' })}`}>{project.name}{entry?.source === 'weekly' && project.archivedOn && <small className="nt-muted"> · 已归档</small>}<span className="v2-project-arrow" aria-hidden="true"> →</span></Link>;
}

/** 项目汇总和周报共用标题条；排序把手、区间统计和业务操作由各入口提供。 */
export function ProjectHeading({ projectId, entry, handle, details, actions, level = 'h3' }: {
  projectId: string;
  entry?: ProjectEntry;
  handle: ReactNode;
  details?: ReactNode;
  actions?: ReactNode;
  level?: 'h2' | 'h3';
}) {
  const { data } = useWorkspace();
  const project = data.projects.find((row) => row.id === projectId);
  if (!project) return null;
  const Heading = level;
  const leads = project.members.filter((row) => row.roles.includes('project_lead'))
    .map((row) => data.accounts.find((account) => account.id === row.accountId)?.displayName ?? '历史成员').join('、');

  return <header className="v2-project-heading">
    <div className="v2-project-summary">
      <Heading className="v2-project-title">{handle}<ProjectMark project={project} /><ProjectLink projectId={projectId} entry={entry} /></Heading>
      {details}
    </div>
    <div className="v2-project-actions"><span className="v2-project-leads">研发负责人 {leads || '未设置'}</span>{actions}</div>
  </header>;
}
