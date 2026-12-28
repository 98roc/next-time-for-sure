import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { PeriodSpan } from './period-range';
import { useLocation } from 'react-router-dom';

type WeeklyVisit = {
  key: string;
  span: PeriodSpan | null;
  pair: { summary: string; plan: string };
  view: 'project' | 'people';
  filter: string;
  expanded: Set<string>;
  scrollTop: number;
  anchor: string;
  offset: number;
};

const Visits = createContext<{
  visit: WeeklyVisit | null;
  remember: (visit: WeeklyVisit) => void;
} | null>(null);

/** 只保留当前账号和团队最近一次进入项目的周报现场，不缓存任务内容。 */
export function WeeklyNavigationProvider({ children }: { children: ReactNode }) {
  const [visit, remember] = useState<WeeklyVisit | null>(null);
  return <Visits.Provider value={{ visit, remember }}>{children}</Visits.Provider>;
}

/** 仅后退到原来的历史条目时复用筛选，侧栏重新进入周报仍使用默认值。 */
export function useWeeklyNavigation() {
  const { key } = useLocation(), visits = useContext(Visits);
  if (!visits) throw new Error('缺少周报导航上下文');
  const [initial] = useState(() => visits.visit?.key === key ? visits.visit : null);
  const { remember } = visits;
  function save(link: HTMLAnchorElement, selection: Pick<WeeklyVisit, 'pair' | 'view' | 'filter' | 'expanded' | 'span'>) {
    const main = link.closest('main');
    if (!main) return;
    remember({ ...selection, key, scrollTop: main.scrollTop, anchor: link.dataset.weeklyAnchor ?? '',
      offset: link.getBoundingClientRect().top - main.getBoundingClientRect().top });
  }
  return { initial, save };
}

/** 首次取得列表后按项目标题定位。人员视角的定位点包含人员标识，项目移除时回退到原滚动距离。 */
export function useWeeklyScroll(visit: WeeklyVisit | null, ready: boolean) {
  const heading = useRef<HTMLElement>(null), restored = useRef(false);
  useLayoutEffect(() => {
    const main = heading.current?.closest('main');
    if (!visit || !ready || !main || restored.current) return;

    // 等外层里程碑导航完成初始定位；后续轮询或手动筛选不再拉回旧位置。
    const frame = requestAnimationFrame(() => {
      const link = Array.from(main.querySelectorAll<HTMLAnchorElement>('[data-weekly-anchor]'))
        .find((item) => item.dataset.weeklyAnchor === visit.anchor);
      main.scrollTop = link
        ? main.scrollTop + link.getBoundingClientRect().top - main.getBoundingClientRect().top - visit.offset
        : visit.scrollTop;
      restored.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [visit, ready]);
  return heading;
}
