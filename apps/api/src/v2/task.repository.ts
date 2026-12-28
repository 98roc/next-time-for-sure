import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { v2ArrangementSchema, v2PlanningChangeSchema, v2TaskEventSchema, v2TaskSchema, type V2PlanningChange, type V2Task, type V2TaskEvent } from '@ntfs/contracts';
import { dbTime, decodeJson, instantColumn } from './repository-utils.js';
import { V2TaskReminderRepository } from './task-reminder.repository.js';

const taskSelect = `SELECT id,kind,team_id AS teamId,project_id AS projectId,creator_id AS creatorId,executor_id AS executorId,milestone_id AS milestoneId,title,COALESCE(remark,'') AS remark,priority,status,version,actual_days + 0e0 AS actualDays,ai_contribution AS aiContribution,${instantColumn('started_at','startedAt')},${instantColumn('completed_at','completedAt')},${instantColumn('deleted_at','deletedAt')},${instantColumn('created_at','createdAt')},${instantColumn('updated_at','updatedAt')} FROM v2_tasks`;

/** 任务与安排集中访问；调用者必须在同一身份及组织事务内完成规则检查。 */
export class V2TaskRepository {
  constructor(private readonly manager: EntityManager) {}

  /** 只从数据库返回已授权项目及本人私人任务，历史对象由单独接口授权。 */
  async visible(ownerId: string, projectIds: string[]): Promise<V2Task[]> {
    const projectClause = projectIds.length ? ` OR (kind='project' AND project_id IN (${projectIds.map(() => '?').join(',')}))` : '';
    return z.array(v2TaskSchema).parse(await this.manager.query(`${taskSelect} WHERE deleted_at IS NULL AND ((kind='private' AND executor_id=?)${projectClause}) ORDER BY priority,created_at,id`, [ownerId, ...projectIds]));
  }

  /** 同一组织锁内读取聚合；逻辑删除记录可用于幂等及历史权限判断。 */
  async get(id: string): Promise<V2Task | undefined> { return z.array(v2TaskSchema).parse(await this.manager.query(`${taskSelect} WHERE id=?`, [id]))[0]; }

  /** 创建任务和其事件，首个区间及个人位置由上层在同事务建立。 */
  async insert(task: V2Task, actorId: string, planningChanges: V2PlanningChange[] = []): Promise<void> {
    await this.manager.query(`INSERT INTO v2_tasks(id,kind,team_id,project_id,creator_id,executor_id,milestone_id,title,remark,priority,status,actual_days,ai_contribution,started_at,completed_at,history_known_from,version,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [task.id, task.kind, task.teamId, task.projectId, task.creatorId, task.executorId, task.milestoneId, task.title, task.remark ?? '', task.priority, task.status, task.actualDays ?? null, task.aiContribution ?? null, dbTime(task.startedAt ?? null), dbTime(task.completedAt), dbTime(task.createdAt), task.version, dbTime(task.createdAt), dbTime(task.updatedAt)]);
    await this.event(task, actorId, 'created', null, planningChanges);
  }

  /** 每次聚合更新只追加一个对应版本事件，执行人代改由实际 actorId 留痕。 */
  async update(previous: V2Task, task: V2Task, actorId: string | null, action: V2TaskEvent['action'] = 'updated', planningChanges: V2PlanningChange[] = []): Promise<void> {
    await this.manager.query('UPDATE v2_tasks SET title=?,remark=?,executor_id=?,milestone_id=?,priority=?,status=?,started_at=?,completed_at=?,actual_days=?,ai_contribution=?,deleted_at=?,version=?,updated_at=? WHERE id=?', [task.title, task.remark ?? '', task.executorId, task.milestoneId, task.priority, task.status, dbTime(task.startedAt ?? null), dbTime(task.completedAt), task.actualDays ?? null, task.aiContribution ?? null, dbTime(task.deletedAt), task.version, dbTime(task.updatedAt), task.id]);
    if ((task.status === 'completed' && previous.status !== 'completed') || (task.deletedAt && !previous.deletedAt)) {
      await new V2TaskReminderRepository(this.manager).clear(task.id);
    }
    await this.event(task, actorId, action, previous.status, planningChanges);
  }

  /** 事件快照保留当前业务字段及备注，不保存认证或旧版说明内容。 */
  async event(task: V2Task, actorId: string | null, action: V2TaskEvent['action'], beforeStatus: V2TaskEvent['beforeStatus'], planningChanges: V2PlanningChange[] = []): Promise<void> {
    const names = z.array(z.object({ id: z.string(), name: z.string() })).parse(await this.manager.query('SELECT id,display_name AS name FROM accounts WHERE id IN (?,?)', [task.executorId, actorId]));
    const projects = task.projectId ? z.array(z.object({ name: z.string() })).parse(await this.manager.query('SELECT name FROM projects WHERE id=?', [task.projectId])) : [];
    const snapshot = { task, planningChanges, projectName: projects[0]?.name ?? null, executorName: names.find((row) => row.id === task.executorId)?.name ?? null, actorName: names.find((row) => row.id === actorId)?.name ?? null };
    await this.manager.query('INSERT INTO v2_task_events(id,task_id,sequence,actor_id,action,before_status,snapshot_json,occurred_at) VALUES (?,?,?,?,?,?,?,?)', [randomUUID(), task.id, task.version, actorId, action, beforeStatus, JSON.stringify(snapshot), dbTime(task.updatedAt)]);
  }

  /** 读取已授权任务的不可变事件；排序在相同毫秒下仍以版本稳定。 */
  async history(taskIds: string[]): Promise<V2TaskEvent[]> {
    if (!taskIds.length) return [];
    const rows = z.array(z.object({ snapshot_json: z.unknown(), id: z.string(), taskId: z.string(), sequence: z.number(), actorId: z.string().nullable(), action: z.string(), beforeStatus: z.string().nullable(), occurredAt: z.string() })).parse(await this.manager.query(`SELECT id,task_id AS taskId,sequence,actor_id AS actorId,action,before_status AS beforeStatus,snapshot_json,${instantColumn('occurred_at','occurredAt')} FROM v2_task_events WHERE task_id IN (${taskIds.map(() => '?').join(',')}) ORDER BY occurred_at,sequence`, taskIds));
    const converted = z.array(z.object({ taskId: z.string(), sourceTaskId: z.string().nullable() })).parse(await this.manager.query(`SELECT converted_task_id AS taskId,source_task_id AS sourceTaskId FROM v2_backlog WHERE converted_task_id IN (${taskIds.map(() => '?').join(',')})`, taskIds));
    const sources = new Map(converted.map((item) => [item.taskId, item.sourceTaskId]));
    return rows.map(({ snapshot_json, ...row }) => {
      const decoded = decodeJson(snapshot_json);
      const envelope = z.object({ task: v2TaskSchema, planningChanges: z.array(v2PlanningChangeSchema).optional(), projectName: z.string().nullable().optional(), executorName: z.string().nullable(), actorName: z.string().nullable() }).safeParse(decoded);
      // 早期或迁移缺证据的快照明确保留空姓名，不拿现有账号姓名伪造历史。
      return v2TaskEventSchema.parse({ ...row, planningChanges: envelope.success ? envelope.data.planningChanges : undefined, fromBacklog: sources.has(row.taskId), sourceTaskId: sources.get(row.taskId) ?? undefined, snapshot: envelope.success ? envelope.data.task : decoded, projectName: envelope.success ? envelope.data.projectName ?? null : null, executorName: envelope.success ? envelope.data.executorName : null, actorName: envelope.success ? envelope.data.actorName : null });
    });
  }

  /** 历史总结也需已删除项目任务，但不能因历史而读取他人私人内容。 */
  async projectTaskIds(projectIds: string[]): Promise<string[]> {
    if (!projectIds.length) return [];
    return z.array(z.object({ id: z.string() })).parse(await this.manager.query(`SELECT id FROM v2_tasks WHERE kind='project' AND project_id IN (${projectIds.map(() => '?').join(',')})`, projectIds)).map((row) => row.id);
  }

  /** 人员共享顺序保留已删除任务和改派前的执行人；调用方只传当前团队的项目。 */
  async projectExecutorIds(projectIds: string[]): Promise<string[]> {
    if (!projectIds.length) return [];
    const placeholders = projectIds.map(() => '?').join(',');
    const rows = z.array(z.object({ executorId: z.string().nullable() })).parse(await this.manager.query(`
      SELECT executor_id AS executorId FROM v2_tasks WHERE kind='project' AND project_id IN (${placeholders})
      UNION
      SELECT NULLIF(COALESCE(JSON_UNQUOTE(JSON_EXTRACT(e.snapshot_json,'$.task.executorId')),JSON_UNQUOTE(JSON_EXTRACT(e.snapshot_json,'$.executorId'))),'null') AS executorId
      FROM v2_task_events e JOIN v2_tasks t ON t.id=e.task_id WHERE t.kind='project' AND t.project_id IN (${placeholders})
    `, [...projectIds, ...projectIds]));
    return rows.flatMap((row) => row.executorId ? [row.executorId] : []);
  }

  /** 项目排序保留历史任务位置，不向该项目权限之外暴露任何对象。 */
  async projectOrderTasks(projectIds: string[]): Promise<V2Task[]> {
    if (!projectIds.length) return [];
    return z.array(v2TaskSchema).parse(await this.manager.query(`${taskSelect} WHERE kind='project' AND project_id IN (${projectIds.map(() => '?').join(',')}) ORDER BY priority,created_at,id`, projectIds));
  }

  /** 项目页排序只需标识和时间，历史删除项也要保留在完整顺序中。 */
  async orderItems(projectIds: string[]) {
    if (!projectIds.length) return [];
    return z.array(z.object({ id: z.string(), projectId: z.string(), createdAt: z.string().nullable() })).parse(await this.manager.query(
      `SELECT id,project_id AS projectId,${instantColumn('created_at', 'createdAt')} FROM v2_tasks
       WHERE kind='project' AND project_id IN (${projectIds.map(() => '?').join(',')}) ORDER BY priority,created_at,id`, projectIds));
  }

  /** 双栏只需有效排期对应的任务及历史总结中仍存在的任务。后者即使已改期，也参与文字版版本校验。 */
  async periodTasks(projectIds: string[], periodIds: string[], historicalIds: string[]) {
    if (!projectIds.length || !periodIds.length) return [];
    const historical = historicalIds.length ? ` OR id IN (${historicalIds.map(() => '?').join(',')})` : '';
    return z.array(v2TaskSchema).parse(await this.manager.query(
      `${taskSelect} WHERE kind='project' AND deleted_at IS NULL AND project_id IN (${projectIds.map(() => '?').join(',')})
       AND (id IN (SELECT task_id FROM v2_arrangements WHERE period_id IN (${periodIds.map(() => '?').join(',')}))${historical})
       ORDER BY priority,created_at,id`, [...projectIds, ...periodIds, ...historicalIds]));
  }

  /** 当前安排供编辑使用，历史总结不能用此查询替代有效时间片。 */
  async arrangements(taskIds: string[], periodIds?: string[]) {
    if (!taskIds.length || periodIds?.length === 0) return [];
    const periods = periodIds ? ` AND a.period_id IN (${periodIds.map(() => '?').join(',')})` : '';
    return z.array(v2ArrangementSchema.extend({ plannedDays: z.coerce.number().nullable(), unplanned: z.coerce.boolean().nullable() })).parse(await this.manager.query(`SELECT a.task_id AS taskId,a.period_id AS periodId,a.planned_days AS plannedDays,a.work_note AS workNote,a.carried_from_period_id AS carriedFromPeriodId,a.position,a.version,l.unplanned FROM v2_arrangements a LEFT JOIN v2_task_planning_labels l ON l.task_id=a.task_id AND l.period_id=a.period_id WHERE a.task_id IN (${taskIds.map(() => '?').join(',')})${periods} ORDER BY a.position,a.task_id`, [...taskIds, ...(periodIds ?? [])]));
  }

  /** 新安排保留内容和来源；系统顺延复制预计值，但不复制人工工作文本。 */
  async addArrangement(task: V2Task, periodId: string, plannedDays: number | null, actorId: string | null, now: string, workNote = '', carriedFromPeriodId: string | null = null): Promise<void> {
    await this.manager.query('INSERT INTO v2_arrangements(task_id,period_id,team_id,planned_days,work_note,carried_from_period_id,position) SELECT ?,?,?,?,?,?,COALESCE(MAX(position),-1)+1 FROM v2_arrangements WHERE period_id=?', [task.id, periodId, task.teamId, plannedDays, workNote, carriedFromPeriodId, periodId]);
    // 首次追加默认不勾选；取消后重加保留原值，系统顺延也不复制来源周期标签。
    await this.manager.query('INSERT IGNORE INTO v2_task_planning_labels(task_id,period_id,team_id,unplanned,updated_by,updated_at) VALUES (?,?,?,0,?,?)', [task.id, periodId, task.teamId, actorId, dbTime(now)]);
    await this.arrangementEvent(task.id, periodId, plannedDays, actorId, now, workNote, carriedFromPeriodId);
  }

  /** 关闭片段后删除当前关系；补录完成只作废未经人工修改的系统顺延。 */
  async removeArrangement(taskId: string, periodId: string, now: string, voided = false): Promise<void> {
    await this.manager.query('UPDATE v2_arrangement_history SET valid_until=? WHERE task_id=? AND period_id=? AND valid_until IS NULL', [dbTime(now), taskId, periodId]);
    if (voided) await this.manager.query('UPDATE v2_arrangement_history SET voided=1 WHERE task_id=? AND period_id=?', [taskId, periodId]);
    await this.manager.query('DELETE FROM v2_arrangements WHERE task_id=? AND period_id=?', [taskId, periodId]);
  }

  /** 内容或估算变更保留历史及顺延来源；省略工作内容时不清空旧值。 */
  async estimate(task: V2Task, periodId: string, plannedDays: number | null, actorId: string, now: string, workNote?: string): Promise<void> {
    const old = (await this.arrangements([task.id])).find((row) => row.periodId === periodId);
    if (!old) throw new Error('周期安排已不存在');
    const note = workNote ?? old.workNote ?? '';
    await this.manager.query('UPDATE v2_arrangements SET planned_days=?,work_note=?,version=version+1 WHERE task_id=? AND period_id=?', [plannedDays, note, task.id, periodId]);
    await this.manager.query('UPDATE v2_arrangement_history SET valid_until=? WHERE task_id=? AND period_id=? AND valid_until IS NULL', [dbTime(now), task.id, periodId]);
    await this.arrangementEvent(task.id, periodId, plannedDays, actorId, now, note, old.carriedFromPeriodId ?? null);
  }

  /** 同一来源的实际写入时刻用于审计；自动操作以空操作者明确标识。 */
  private async arrangementEvent(taskId: string, periodId: string, plannedDays: number | null, actorId: string | null, now: string, workNote: string, carriedFromPeriodId: string | null): Promise<void> {
    await this.manager.query('INSERT INTO v2_arrangement_history(id,task_id,period_id,actor_id,planned_days,work_note,carried_from_period_id,provenance,valid_from) VALUES (?,?,?,?,?,?,?,?,?)', [randomUUID(), taskId, periodId, actorId, plannedDays, workNote, carriedFromPeriodId, actorId === null ? 'carried' : 'scheduled', dbTime(now)]);
  }
}
