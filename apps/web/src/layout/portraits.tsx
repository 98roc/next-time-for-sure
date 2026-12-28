import { avatarCount, projectIconCount } from '@ntfs/contracts';
import { Icon, type IconName } from './icon';
import './portraits.css';

const projectOptions = [
  ['layers', '图层'], ['chart', '图表'], ['phone', '手机'], ['projects', '文件夹'], ['date', '日历'],
  ['work', '看板'], ['team', '团队'], ['flag', '旗帜'], ['pin', '图钉'], ['mail', '信封'],
  ['code', '代码'], ['database', '数据库'], ['cloud', '云服务'], ['terminal', '终端'], ['pen', '设计'],
  ['rocket', '发布'], ['box', '组件'], ['shield', '安全'], ['globe', '网站'], ['chip', '芯片'],
  ['monitor', '桌面端'], ['pulse', '监控'], ['branches', '版本管理'], ['bulb', '灵感'], ['notebook', '文档'],
  ['photo', '素材'], ['target', '目标'], ['cart', '商城'], ['coffee', '咖啡'], ['cat', '猫咪'],
] satisfies [IconName, string][];
const avatarNames = ['发髻', '圆眼镜', '齐刘海', '卷发', '黑框眼镜', '高马尾', '短发', '长发眼镜',
  '工位猫', '橘猫', '黑猫', '暹罗猫', '小熊', '熊猫', '兔子', '柴犬',
  '考拉', '狐狸', '小猪', '水獭', '企鹅', '小鸡', '小熊猫', '垂耳犬',
  '星际领航员', '墨镜橘', '夜班队长', '耳机猫', '疾风白', '见习魔法师'];

// 夜班队长只供手动选择，避免其他账号被自动分配到这款头像。
const automaticAvatars = avatarNames.map((_, index) => index).filter((index) => index !== 26);

/** 仅用稳定标识选出默认图案，列表位置、姓名和主题变化不影响结果。 */
function pattern(id: string, count: number) {
  let index = 0;
  for (const character of id) index = (index * 31 + character.charCodeAt(0)) % count;
  return index;
}

/** 本地矢量头像，姓名或按钮名称由外层提供。 */
export function Avatar({ account, size = 28 }: { account: { id: string; avatar?: number | null | undefined }; size?: number }) {
  const number = account.avatar ?? automaticAvatars[pattern(account.id, automaticAvatars.length)];
  return <svg className="desk-avatar" aria-hidden="true" viewBox="0 0 48 48" width={size} height={size}>
    <use href={`/desk.svg#avatar-${number}`} />
  </svg>;
}

/** 颜色与图案配套，同一个项目在看板、周报和设置中保持一致。 */
export function ProjectMark({ project, small }: { project: { id: string; icon?: number | null | undefined }; small?: boolean }) {
  const number = project.icon ?? pattern(project.id, projectIconCount);
  return <span aria-hidden="true" className={`desk-mark tone-${number % 5}${small ? ' small' : ''}`}>
    <Icon name={projectOptions[number]?.[0] ?? 'projects'} size={small ? 16 : 19} />
  </span>;
}

/** 只更新当前表单草稿，随所属表单一并保存。 */
export function PatternPicker({ kind, value, onChange }: { kind: 'avatar' | 'icon'; value: number | null; onChange: (choice: number) => void }) {
  const person = kind === 'avatar';
  return <div className={`pattern-picker picker-${kind}`} role="group" aria-label={person ? '选择头像' : '选择项目图标'}>
    {Array.from({ length: person ? avatarCount : projectIconCount }, (_, index) => {
      const title = person ? avatarNames[index] : projectOptions[index]?.[1];
      return <button type="button" key={index} aria-label={title} title={title} aria-pressed={value === index} onClick={() => onChange(index)}>
        {person ? <Avatar account={{ id: '', avatar: index }} size={44} /> : <ProjectMark project={{ id: '', icon: index }} />}
      </button>;
    })}
  </div>;
}
