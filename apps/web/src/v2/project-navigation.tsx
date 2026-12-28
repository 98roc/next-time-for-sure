import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { PeriodSpan } from './period-range';
import { useLocation } from 'react-router-dom';

type WeeklySelection = {
  pair: { summary: string; plan: string };
  view: 'project' | 'people';
  filter: string;
  expanded: Set<string>;
  span: PeriodSpan | null;
};
type OverviewSelection = { periodId: string; span: PeriodSpan | null };
type Position = { key: string; scrollTop: number; anchor: string; offset: number };

/** 周报和项目汇总分别记住最近一次进入详情前的筛选和位置，不缓存任务内容。 */
function createProjectVisits<T>() {
  type Visit = T & Position;
  const Visits = createContext<{ visit: Visit | null; remember: (visit: Visit) => void } | null>(null);

  function Provider({ children }: { children: ReactNode }) {
    const [visit, remember] = useState<Visit | null>(null);
    return <Visits.Provider value={{ visit, remember }}>{children}</Visits.Provider>;
  }

  /** 只在回到原历史条目时复用，重新点侧栏或刷新仍从默认值开始。 */
  function useNavigation() {
    const { key } = useLocation(), visits = useContext(Visits);
    if (!visits) throw new Error('缺少项目导航上下文');
    const [initial] = useState(() => visits.visit?.key === key ? visits.visit : null);
    const { remember } = visits;
    function save(link: HTMLAnchorElement, selection: T) {
      const main = link.closest('main');
      if (!main) return;
      remember({ ...selection, key, scrollTop: main.scrollTop, anchor: link.dataset.projectAnchor ?? '',
        offset: link.getBoundingClientRect().top - main.getBoundingClientRect().top });
    }
    return { initial, save };
  }

  return { Provider, useNavigation };
}

const { Provider: WeeklyVisits, useNavigation: useWeeklyNavigation } = createProjectVisits<WeeklySelection>();
const { Provider: OverviewVisits, useNavigation: useOverviewNavigation } = createProjectVisits<OverviewSelection>();
export { useWeeklyNavigation, useOverviewNavigation };

/** 随账号或团队切换重建，两个入口的日期和滚动位置互不影响。 */
export function ProjectNavigationProvider({ children }: { children: ReactNode }) {
  return <WeeklyVisits><OverviewVisits>{children}</OverviewVisits></WeeklyVisits>;
}

/** 首次取得列表后按项目标题定位。人员视角的定位点包含人员标识，项目移除时回退到原滚动距离。 */
export function useProjectScroll(visit: Position | null, ready: boolean) {
  const heading = useRef<HTMLElement>(null), restored = useRef(false);
  useLayoutEffect(() => {
    const main = heading.current?.closest('main');
    if (!visit || !ready || !main || restored.current) return;

    // 等外层里程碑导航完成初始定位；后续轮询或手动筛选不再拉回旧位置。
    const frame = requestAnimationFrame(() => {
      const link = Array.from(main.querySelectorAll<HTMLAnchorElement>('[data-project-anchor]'))
        .find((item) => item.dataset.projectAnchor === visit.anchor);
      main.scrollTop = link
        ? main.scrollTop + link.getBoundingClientRect().top - main.getBoundingClientRect().top - visit.offset
        : visit.scrollTop;
      restored.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [visit, ready]);
  return heading;
}
