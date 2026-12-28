import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 旧账号和项目保持空值，通过稳定 ID 分配图案，不批量改动业务记录或版本。 */
export class Appearance1798542000000 implements MigrationInterface {
  name = 'Appearance1798542000000';

  async up(runner: QueryRunner): Promise<void> {
    if (!await runner.hasColumn('accounts', 'avatar')) {
      await runner.query("ALTER TABLE accounts ADD COLUMN avatar TINYINT UNSIGNED NULL COMMENT '内置账号头像编号，空值按账号标识自动分配'");
    }
    if (!await runner.hasColumn('projects', 'icon')) {
      await runner.query("ALTER TABLE projects ADD COLUMN icon TINYINT UNSIGNED NULL COMMENT '内置项目图标编号，空值按项目标识自动分配'");
    }
  }

  async down(): Promise<void> { throw new Error('需保留用户选择的头像和项目图标，回退请使用备份。'); }
}
