import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 退回后以只读原任务保留历史，后续转换仍使用独立的 converted_task_id。 */
export class BacklogSource1798495200000 implements MigrationInterface {
  name = 'BacklogSource1798495200000';

  async up(runner: QueryRunner): Promise<void> {
    if (await runner.hasColumn('v2_backlog', 'source_task_id')) return;
    await runner.query(`ALTER TABLE v2_backlog
      ADD COLUMN source_task_id CHAR(36) NULL COMMENT '退回待建的原任务标识，直接新增的待建为空',
      ADD UNIQUE KEY uq_v2_backlog_source (source_task_id),
      ADD CONSTRAINT fk_v2_backlog_source FOREIGN KEY (source_task_id) REFERENCES v2_tasks(id)`);
  }

  async down(): Promise<void> { throw new Error('退回记录关联任务历史，请使用备份恢复。'); }
}
