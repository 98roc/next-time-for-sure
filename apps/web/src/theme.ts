export type Theme = 'system' | 'light' | 'dark';
const key = 'ntfs.theme';

/** 仅允许已支持的配色值。跟随系统时由根节点的 color-scheme 自动响应系统变化。 */
function applyTheme(value: string | null): Theme {
  const theme = value === 'light' || value === 'dark' ? value : 'system';
  document.documentElement.style.colorScheme = theme === 'system' ? '' : theme;
  return theme;
}

/** 只读取已应用的主题，避免组件重新挂载时覆盖未能持久化的选择。 */
export function currentTheme(): Theme {
  const scheme = document.documentElement.style.colorScheme;
  return scheme === 'light' || scheme === 'dark' ? scheme : 'system';
}

/** 在 React 首次渲染前应用本机偏好，浏览器禁用存储时仍能打开工作区。 */
export function initializeTheme() {
  try { applyTheme(localStorage.getItem(key)); }
  catch { applyTheme(null); }
}

/** 先切换当前页面，再保存本机偏好。存储失败由界面提示。 */
export function saveTheme(theme: Theme) {
  applyTheme(theme);
  if (theme === 'system') localStorage.removeItem(key);
  else localStorage.setItem(key, theme);
}

/** 同源标签页切换或清除偏好时同步，组件卸载后取消监听。 */
export function watchTheme(update: (theme: Theme) => void) {
  function sync(event: StorageEvent) {
    if (event.key === key || event.key === null) update(applyTheme(event.newValue));
  }
  window.addEventListener('storage', sync);
  return () => window.removeEventListener('storage', sync);
}
