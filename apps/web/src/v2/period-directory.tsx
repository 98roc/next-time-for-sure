import { useEffect, useRef, useState } from 'react';
import { v2DateSchema } from '@ntfs/contracts';
import { periodLabel } from './controls';
import { ModalPage, useModal } from './modal';
import { periodRange, periodsInSpan, type PeriodSpan } from './period-range';
import { useWorkspace } from './workspace';
import './period-select.css';

/** 统一补齐月、日，避免无效日期在跨月、跨年区间内误命中。 */
function datePrefix(input: string) {
  const keyword = input.trim().replaceAll('/', '-');
  if (!keyword || /^\d{1,4}$/.test(keyword)) return keyword;
  const match = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(keyword);
  if (!match) return null;
  const [, year, month = '', day] = match;
  const prefix = `${year}-${month.padStart(2, '0')}`;
  const date = `${prefix}-${(day ?? '1').padStart(2, '0')}`;
  return v2DateSchema.safeParse(date).success ? (day ? date : prefix) : null;
}

type Props = { initial: PeriodSpan | null; onApply: (span: PeriodSpan | null) => void };

/** 先选起点再选终点，搜索只过滤候选列表，范围始终包含两端之间的全部区间。 */
export function PeriodDirectory({ initial, onApply }: Props) {
  const { data: { periods, today, periodWindow } } = useWorkspace(), modal = useModal();
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState(initial);
  const [pickingEnd, setPickingEnd] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const keyword = datePrefix(search);
  const matches = keyword === null ? [] : periods.filter(({ startOn, endOn }) =>
    startOn.slice(0, keyword.length) <= keyword && keyword <= endOn.slice(0, keyword.length));
  const { current, visible } = periodRange(periods, today, periodWindow);
  const chosen = draft ? periodsInSpan(periods, draft) : visible;
  const first = chosen[0], last = chosen.at(-1);
  const focusId = initial ? periodsInSpan(periods, initial)[0]?.id : visible[0]?.id;

  // 父级在布局阶段打开原生 dialog。首次展示时定位，点选起点后不跳动。
  useEffect(() => {
    if (keyword === '') anchor.current?.scrollIntoView({ block: 'start' });
  }, [focusId, keyword]);

  function mark(id: string) {
    if (pickingEnd && draft) {
      setDraft({ first: draft.first, last: id });
      setPickingEnd(false);
    } else {
      setDraft({ first: id, last: id });
      setPickingEnd(true);
    }
  }

  function apply(span: PeriodSpan | null) {
    onApply(span);
    modal.finish();
  }

  function selectAll() {
    const start = periods[0], end = periods.at(-1);
    if (start && end) setDraft({ first: start.id, last: end.id });
    setPickingEnd(false);
  }

  return <ModalPage title="临时展示范围" compact hideCloseAction
    onClose={modal.back} className="v2-period-directory"
    footerNote={<button type="button" className="v2-span-reset" disabled={!initial && !draft} onClick={() => apply(null)}>
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 5v6h6M3 11a9 9 0 1 1 2.6 7.4" /></svg>
      恢复默认
    </button>}
    actions={<><button onClick={modal.back}>取消</button>
      <button className="nt-primary" disabled={!chosen.length} onClick={() => apply(draft)}>应用范围</button></>}>
    <div className="v2-span-heading" aria-live="polite">
      {first && last ? <div className="v2-span-summary">
        <strong>{first.startOn}</strong>
        <svg aria-label="至" role="img" viewBox="0 0 24 24"><path d="M3 12h18m-6-6 6 6-6 6" /></svg>
        <strong>{last.endOn}</strong>
        <span>{chosen.length} 个区间</span>
      </div> : '区间已变更，请重新选择'}
    </div>
    <div className="v2-span-tools">
      <div className="v2-span-search">
        <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="7" /><path d="m16 16 5 5" /></svg>
        <input type="search" aria-label="查找区间" data-v2-autofocus placeholder="搜索年月或日期，如 2026-12"
          value={search} onChange={(event) => setSearch(event.target.value)} />
      </div>
      <button type="button" className="v2-span-all" onClick={selectAll}>全选</button>
    </div>
    <div className="v2-period-options">
      {matches.map((period) => {
        const edge = period === first || period === last;
        const included = Boolean(first && last && first.startOn <= period.startOn && period.startOn <= last.startOn);
        return <button key={period.id} type="button" ref={period.id === focusId ? anchor : undefined}
          aria-pressed={included} data-start={period === first} data-end={period === last} onClick={() => mark(period.id)}>
          <span className="v2-span-point" aria-hidden="true" />
          <span className="v2-span-dates">{periodLabel(period)}</span>
          {period === periods[current] && <small className="v2-span-current">当前</small>}
          {edge && <small>{first === last ? (pickingEnd ? '起点' : '已选') : period === first ? '起点' : '终点'}</small>}
        </button>;
      })}
      {!matches.length && <p role="status">未找到匹配的日期区间</p>}
    </div>
  </ModalPage>;
}
