import { useState } from 'react';
import { periodLabel } from './controls';
import { useModal } from './modal';
import { periodRange, periodsInSpan, type PeriodSpan } from './period-range';
import { PeriodDirectory } from './period-directory';
import { useWorkspace } from './workspace';

type Props = {
  options: ReturnType<typeof usePeriodOptions>;
  label: string;
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  required?: boolean;
  /** 提供此文案时，允许取消日期筛选。 */
  allLabel?: string;
  unknown?: boolean;
  /** 多条排期共用，禁止重复选择同一区间。 */
  unavailable?: (id: string) => boolean;
};

/** 调用方决定共享边界。仅保存在当前页面或排期草稿中，不改团队窗口或实际选值。 */
export function usePeriodOptions(initial: PeriodSpan | null = null) {
  const { data: { periods, today, periodWindow } } = useWorkspace();
  const [span, setSpan] = useState(initial);
  const { current, visible } = periodRange(periods, today, periodWindow);
  const temporary = periodsInSpan(periods, span);
  return {
    periods, current: periods[current], visible: temporary.length ? temporary : visible,
    span: temporary.length ? span : null, setSpan,
  };
}

/** 保留联动或历史排期的已选值，调整展示范围不会触发实际改排。 */
export function PeriodSelect({ options, label, value, disabled, required, allLabel, unknown, unavailable, onChange }: Props) {
  const modal = useModal();
  const { periods, current, visible, span, setSpan } = options;
  const selected = periods.find((row) => row.id === value);
  const outside = selected && !visible.includes(selected) ? selected : null;

  const rows = outside ? [...visible, outside].sort((a, b) => a.startOn.localeCompare(b.startOn)) : visible;

  function choose(id: string) {
    if (id === 'browse') {
      modal.push(<PeriodDirectory initial={span} onApply={setSpan} />);
    } else if (id !== value) {
      onChange(id);
    }
  }

  return <select aria-label={label} value={value} required={required} disabled={disabled} onChange={(event) => choose(event.target.value)}>
    {required && <option value="">请选择日期区间</option>}
    {allLabel && <option value="all">{allLabel}</option>}
    {unknown && <option value="unknown">完成日期不可还原</option>}
    {rows.map((period) => <option key={period.id} value={period.id} disabled={unavailable?.(period.id)}
      className={period === current ? 'v2-current-option' : undefined}>{periodLabel(period)}{period === outside ? '（已选）' : ''}</option>)}
    {periods.length > 1 && <option value="browse">{span ? `调整展示范围（${visible.length} 个区间）` : '自定义展示范围…'}</option>}
  </select>;
}
