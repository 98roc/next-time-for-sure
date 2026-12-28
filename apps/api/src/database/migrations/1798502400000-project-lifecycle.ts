import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 项目退出工作区时保留旧业务记录与外键。归档日期按上海日历判断历史可见区间。 */
export class ProjectLifecycle1798502400000 implements MigrationInterface {
  name = 'ProjectLifecycle1798502400000';

  async up(runner: QueryRunner): Promise<void> {
    if (!await runner.hasColumn('projects', 'archived_on')) {
      await runner.query("ALTER TABLE projects ADD COLUMN archived_on DATE NULL COMMENT '上海时区项目归档日期，进行中为空'");
    }
    if (!await runner.hasColumn('projects', 'deleted_at')) {
      await runner.query("ALTER TABLE projects ADD COLUMN deleted_at DATETIME(3) NULL COMMENT '空项目删除时间，协调世界时，删除后不再可见'");
    }
  }

  async down(): Promise<void> { throw new Error('项目归档与删除状态需保留，回退请使用备份。'); }
}
