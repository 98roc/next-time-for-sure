import { useEffect, useState } from 'react';
import { currentTheme, saveTheme, watchTheme, type Theme } from '../theme';
import { useMoreMenu } from './use-more-menu';
import { useWorkspace } from './workspace';

const choices = [
  { id: 'light', name: '浅色' },
  { id: 'dark', name: '深色' },
  { id: 'system', name: '跟随系统' },
] as const;

/** 顶栏与选项共用同一组图标，半明半暗的圆表示跟随系统。 */
function ThemeIcon({ mode }: { mode: Theme }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {mode === 'light' && <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>}
    {mode === 'dark' && <path d="M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10Z" />}
    {mode === 'system' && <><circle cx="12" cy="12" r="9" /><path fill="currentColor" stroke="none" d="M12 3a9 9 0 0 1 0 18Z" /></>}
  </svg>;
}

/** 全工作区主题入口，只修改当前设备的显示偏好。 */
export function ThemeButton() {
  const [theme, setTheme] = useState(currentTheme);
  const menu = useMoreMenu(), { notify } = useWorkspace();
  useEffect(() => watchTheme(setTheme), []);
  function choose(mode: Theme) {
    menu.closeAndFocus();
    setTheme(mode);
    try { saveTheme(mode); }
    catch { notify('主题已切换，当前浏览器无法记住选择。'); }
  }
  return <div className="v2-theme" ref={menu.root} onBlur={menu.onBlur} onKeyDown={menu.onKeyDown}>
    <button className="v2-topbar-button" type="button" ref={menu.trigger} aria-label="切换主题"
      title={`切换主题 · ${choices.find((item) => item.id === theme)?.name}`} aria-expanded={menu.open} onClick={menu.toggle}>
      <ThemeIcon mode={theme} />
    </button>
    {menu.open && <div className="v2-theme-options" role="group" aria-label="主题">
      {choices.map(({ id, name }) => <button key={id} type="button" aria-pressed={id === theme} onClick={() => choose(id)}>
        <ThemeIcon mode={id} />{name}
        {id === theme && <svg className="v2-theme-check" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m3 8 3 3 7-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>}
      </button>)}
    </div>}
  </div>;
}
