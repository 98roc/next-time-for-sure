import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { v2BacklogSchema, v2MilestoneSchema, type OrganizationSnapshot, type V2TeamCommand, type V2Backlog, type V2Milestone } from '@ntfs/contracts';
import { instantColumn } from './repository-utils.js';

const milestoneSelect = `SELECT id,project_id AS projectId,title,DATE_FORMAT(expected_on,'%Y-%m-%d') AS expectedOn,status,needs_review AS needsReview,version,${instantColumn('created_at', 'createdAt')} FROM v2_milestones`;
const backlogSelect = `SELECT id,project_id AS projectId,creator_id AS creatorId,title,priority,version,converted_task_id AS convertedTaskId,
  source_task_id AS sourceTaskId,COALESCE((SELECT t.remark FROM v2_tasks t WHERE t.id=v2_backlog.source_task_id AND t.project_id=v2_backlog.project_id),'') AS remark,${instantColumn('deleted_at', 'deletedAt')},${instantColumn('created_at', 'createdAt')} FROM v2_backlog`;
const milestones = z.array(v2MilestoneSchema.extend({ needsReview: z.union([z.boolean(), z.number()]).transform(Boolean) }));

/** 待建和里程碑的持久化层，不复制任务或跨入口状态。 */
export class V2ProjectRepository {
  constructor(private readonly manager: EntityManager) {}

  /** 只统计仍在项目内的工作，已转正式的待建记录不重复计入。 */
  async workCounts(projectId: string) {
    const rows: unknown = await this.manager.query(`SELECT COUNT(*) AS tasks, COUNT(IF(status<>'completed',1,NULL)) AS unfinished,
      (SELECT COUNT(*) FROM v2_backlog WHERE project_id=? AND deleted_at IS NULL AND converted_task_id IS NULL) AS backlog,
      (SELECT COUNT(*) FROM v2_milestones WHERE project_id=? AND deleted_at IS NULL) AS milestones
      FROM v2_tasks WHERE project_id=? AND deleted_at IS NULL`, [projectId, projectId, projectId]);
    const count = z.coerce.number().int().nonnegative();
    return z.tuple([z.object({ tasks: count, unfinished: count, backlog: count, milestones: count })]).parse(rows)[0];
  }

  /** 保留历史外键和事件。空项目删除时解除成员关系，原配置随审计快照保存。 */
  async changeLifecycle(project: OrganizationSnapshot['projects'][number], change: Extract<V2TeamCommand, { action: 'project_lifecycle' }>['change'], actorId: string, today: string) {
    const archivedOn = change === 'archive' ? today : null;
    if (change === 'delete') {
      await this.manager.query('UPDATE projects SET deleted_at=UTC_TIMESTAMP(3),version=version+1 WHERE id=?', [project.id]);
      await this.manager.query('DELETE FROM project_members WHERE project_id=?', [project.id]);
    } else {
      await this.manager.query('UPDATE projects SET archived_on=?,version=version+1 WHERE id=?', [archivedOn, project.id]);
    }
    const action = { archive: 'project.archived', restore: 'project.restored', delete: 'project.deleted' }[change];
    const after = change === 'delete' ? null : { ...project, archivedOn, version: project.version + 1 };
    await this.manager.query('INSERT INTO v2_object_events(id,team_id,project_id,object_id,actor_id,action,payload_json,occurred_at) VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP(3))',
      [randomUUID(), project.teamId, project.id, project.id, actorId, action, JSON.stringify({ before: project, after })]);
  }

  /** 项目列表已经过当前权限裁剪，查询不扩散到其他项目。 */
  async milestones(projectIds: string[]): Promise<V2Milestone[]> { return projectIds.length ? milestones.parse(await this.manager.query(`${milestoneSelect} WHERE deleted_at IS NULL AND project_id IN (${projectIds.map(() => '?').join(',')}) ORDER BY expected_on,id`, projectIds)) : []; }
  /** 目标读取后由服务检查权限及版本；包含已删除记录仅用于删除重试的权限核验。 */
  async milestone(id: string, includeDeleted = false): Promise<V2Milestone | undefined> { return milestones.parse(await this.manager.query(`${milestoneSelect} WHERE id=?${includeDeleted ? '' : ' AND deleted_at IS NULL'}`, [id]))[0]; }
  /** 转换后记录保留用于幂等，但不再出现在待建列表。 */
  async backlog(projectIds: string[]): Promise<V2Backlog[]> { return projectIds.length ? z.array(v2BacklogSchema).parse(await this.manager.query(`${backlogSelect} WHERE deleted_at IS NULL AND converted_task_id IS NULL AND project_id IN (${projectIds.map(() => '?').join(',')}) ORDER BY priority,created_at,id`, projectIds)) : []; }
  /** 删除记录不对外暴露，但同一次删除幂等仍可核对来源。 */
  async backlogItem(id: string): Promise<V2Backlog | undefined> { return z.array(v2BacklogSchema).parse(await this.manager.query(`${backlogSelect} WHERE id=?`, [id]))[0]; }
  /** 直接新增和退回共用写入；原任务只读保留，备注由来源关联读取。 */
  async createBacklog(row: V2Backlog): Promise<void> { await this.manager.query('INSERT INTO v2_backlog(id,project_id,creator_id,title,priority,source_task_id,created_at) VALUES (?,?,?,?,?,?,UTC_TIMESTAMP(3))', [row.id, row.projectId, row.creatorId, row.title, row.priority, row.sourceTaskId ?? null]); }
  /** 修改不会改变创建人或生成审批状态。 */
  async editBacklog(id: string, title: string, priority: number): Promise<void> { await this.manager.query('UPDATE v2_backlog SET title=?,priority=?,version=version+1 WHERE id=?', [title, priority, id]); }
  /** 删除保留必要来源关系与版本。 */
  async deleteBacklog(id: string): Promise<void> { await this.manager.query('UPDATE v2_backlog SET deleted_at=UTC_TIMESTAMP(3),version=version+1 WHERE id=?', [id]); }
  /** 转换由上层同事务创建任务并记实际转换人。 */
  async convertBacklog(id: string, taskId: string, actorId: string): Promise<void> { await this.manager.query('UPDATE v2_backlog SET converted_task_id=?,converted_by=?,version=version+1 WHERE id=?', [taskId, actorId, id]); }
  /** 软删除保留原目标与审计，关联任务由上层在同一事务解除并记录任务历史。 */
  async deleteMilestone(row: V2Milestone, actorId: string): Promise<void> {
    await this.manager.query('UPDATE v2_milestones SET deleted_at=UTC_TIMESTAMP(3),updated_at=UTC_TIMESTAMP(3),version=version+1 WHERE id=?', [row.id]);
    await this.manager.query("INSERT INTO v2_object_events(id,team_id,project_id,object_id,actor_id,action,payload_json,occurred_at) SELECT ?,team_id,id,?,?,'milestone.deleted',?,UTC_TIMESTAMP(3) FROM projects WHERE id=?", [randomUUID(), row.id, actorId, JSON.stringify({ before: row, after: { ...row, version: row.version + 1, deleted: true } }), row.projectId]);
  }
  /** 保存里程碑及实际操作人；不再记录人员归属。 */
  async saveMilestone(row: V2Milestone, create: boolean, actorId: string): Promise<void> {
    const previous = create ? null : await this.milestone(row.id);
    if (create) await this.manager.query('INSERT INTO v2_milestones(id,project_id,title,expected_on,status,needs_review,version,created_at,updated_at) VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))', [row.id, row.projectId, row.title, row.expectedOn, row.status, Number(row.needsReview), row.version]);
    else await this.manager.query('UPDATE v2_milestones SET title=?,expected_on=?,status=?,needs_review=?,version=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?', [row.title, row.expectedOn, row.status, Number(row.needsReview), row.version, row.id]);
    await this.manager.query("INSERT INTO v2_object_events(id,team_id,project_id,object_id,actor_id,action,payload_json,occurred_at) SELECT ?,team_id,id,?,?,'milestone.saved',?,UTC_TIMESTAMP(3) FROM projects WHERE id=?", [randomUUID(), row.id, actorId, JSON.stringify({ before: previous, after: row }), row.projectId]);
  }
}
