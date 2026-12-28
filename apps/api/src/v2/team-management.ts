import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { v2MemberImpactSchema, type V2MemberImpactInput, type V2TeamCommand } from '@ntfs/contracts';
import { requireManagedProject, requireTeamLeader, requireVersion, type V2Context } from './context.js';
import { OrganizationRepository } from '../organization/organization.repository.js';
import { V2TaskRepository } from './task.repository.js';
import { V2PlanningRepository } from './planning.repository.js';
import { requireConfirmation } from './impact.js';
import { shanghaiDate } from './calendar.js';
import { V2ProjectRepository } from './project.repository.js';

/** 移出只检查本项目未完成工作；保留已完成归属及私人任务，不触发隐式转交。 */
export async function memberImpact(manager: EntityManager, context: V2Context, input: V2MemberImpactInput) {
  const project = requireManagedProject(context, input.projectId, input.version);
  if (project.archivedOn) throw new ConflictException('项目已归档，请先恢复项目。');
  const removedIds = project.members.filter((row) => !input.members.some((next) => next.accountId === row.accountId)).map((row) => row.accountId);
  const blockers: { kind: 'task' | 'role'; id: string; title: string; accountId: string | null }[] = [];
  for (const [role, label] of [['project_manager', '项目经理'], ['project_lead', '项目研发负责人']]) {
    if (!input.members.some((row) => row.roles.some((entry) => entry === role))) blockers.push({ kind: 'role', id: role ?? '', title: `至少保留一名${label}`, accountId: null });
  }
  const tasks = await new V2TaskRepository(manager).visible(context.actor.id, [project.id]);
  for (const task of tasks) if (task.kind === 'project' && task.status !== 'completed' && removedIds.includes(task.executorId)) blockers.push({ kind: 'task', id: task.id, title: task.title, accountId: task.executorId });
  return v2MemberImpactSchema.parse({ removedIds, blockers });
}

/** 完整成员及名称同事务保存；锁与任务分配共用，防止检查之后新增未完成任务。 */
export async function mutateTeam(manager: EntityManager, context: V2Context, command: V2TeamCommand): Promise<string[]> {
  const teamId = requireTeamLeader(context), planning = new V2PlanningRepository(manager);
  if (command.action === 'project_lifecycle') {
    const { action, projectId, version, change } = command;
    const today = shanghaiDate(new Date().toISOString());
    const project = requireManagedProject(context, projectId, version);

    // 在组织锁内重算未完成和剩余数量，预览之后新增工作时不能继续执行。
    await requireConfirmation(manager, context, { action, projectId, version, change }, command.confirmation, today);
    await new V2ProjectRepository(manager).changeLifecycle(project, change, context.actor.id, today);
    return [projectId];
  }
  if (command.action === 'set_messages') {
    requireVersion((await planning.settings(teamId)).version, command.version);
    await planning.setMessages(teamId, command.messages); return [teamId];
  }
  const repository = new OrganizationRepository(manager);
  const previous = command.action === 'update_project' ? context.organization.projects.find((row) => row.id === command.projectId && row.teamId === teamId) : undefined;
  if (command.action === 'update_project') {
    const impact = await memberImpact(manager, context, command);
    if (impact.blockers.length) throw new ConflictException(`请先处理：${impact.blockers.map((row) => row.title).join('；')}`);
  } else if (!command.members.some((row) => row.roles.includes('project_manager')) || !command.members.some((row) => row.roles.includes('project_lead'))) throw new ConflictException('项目经理和项目研发负责人都至少保留一人。');

  // 已有停用成员可原样保留，但不能添加停用账号或为其新增角色。
  for (const member of command.members) {
    const account = context.organization.accounts.find((row) => row.id === member.accountId && row.teamId === teamId);
    const old = previous?.members.find((row) => row.accountId === member.accountId);
    if (!account || (account.disabled && (!old || member.roles.some((role) => !old.roles.includes(role))))) throw new ConflictException('新增成员及角色请选择本团队已启用账号。');
  }
  const id = command.action === 'create_project' ? await repository.createProject(teamId, command.name) : command.projectId;
  await manager.query('DELETE FROM project_members WHERE project_id=?', [id]);
  for (const member of command.members) await manager.query('INSERT INTO project_members(project_id,account_id,roles_json) VALUES (?,?,?)', [id, member.accountId, JSON.stringify(member.roles)]);
  // 旧客户端省略图标时保留原值，只有显式选择自动分配才重置。
  const icon = command.icon === undefined ? previous?.icon ?? null : command.icon;
  await manager.query('UPDATE projects SET name=?,icon=?,version=version+1 WHERE id=?', [command.name, icon, id]);
  await manager.query("INSERT INTO v2_object_events(id,team_id,project_id,object_id,actor_id,action,payload_json,occurred_at) VALUES (?,?,?,?,?,'project.configured',?,UTC_TIMESTAMP(3))", [randomUUID(), teamId, id, id, context.actor.id, JSON.stringify({ before: previous ?? null, after: { name: command.name, icon, members: command.members } })]);
  return [id];
}
