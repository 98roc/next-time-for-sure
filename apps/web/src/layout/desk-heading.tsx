import { useState, type ReactNode } from 'react';
import { Icon } from './icon';
import './desk-heading.css';

const scenes = {
  work: { x: 26, y: 28, width: 206, angle: -4, lines: ['点了开始，就算开工。', '我点开始，你来完成。', '下次一定，今天先建。', '先喝一口，就一口。'] },
  weekly: { x: 1, y: 36, width: 232, angle: -4, lines: ['这周……我干了啥来着？', '先看看上周写了啥。', '下周的我，辛苦了。'] },
  team: { x: 65, y: 35, width: 142, angle: -5, lines: ['收到请回 1', '有人在吗？', '都醒了吗？'] },
  projects: { x: 30, y: 26, width: 197, angle: -4, lines: ['就改一个小地方。', '定稿了，第 18 次。', '改回第一版吧。'] },
  milestones: { x: 30, y: 26, width: 197, angle: -4, lines: ['先把旗子插上。', '这次一定准点。', '下个目标，准点下班。'] },
  account: { x: 71, y: 40, width: 161, angle: -3, lines: ['密码是……嗯？', '还好没改名。', '我记在脑子里了。'] },
};
type Scene = keyof typeof scenes;

/** 气泡和插画共享同一坐标系，用户文案仅作为 React 文本渲染。 */
export function DeskScene({ kind, text }: { kind: Scene; text: string }) {
  const { x, y, width, angle } = scenes[kind];
  return <svg className="desk-scene" viewBox="0 0 630 164" aria-hidden="true">
    <use href={`/desk.svg#${kind}`} />
    <text transform={`translate(${x} ${y}) rotate(${angle})`} x={width / 2 + 2} y="28" textAnchor="middle" fill="#191919"
      fontFamily="KaiTi, STKaiti, Microsoft YaHei, sans-serif" fontSize={Math.min(20, (width - 13) / Array.from(text).length)} fontWeight={600}>{text}</text>
  </svg>;
}

/** 长标语完整排入便签，保留原始换行。手动收起不改变抽中的句子。 */
function PaperNote({ message }: { message: string }) {
  const [closed, setClosed] = useState(false);
  return <div className="desk-paper">
    <svg aria-hidden="true" viewBox="0 0 30 30" width="22" height="22" fill="currentColor">
      <ellipse cx="5" cy="12" rx="3" ry="4" /><ellipse cx="11" cy="6" rx="3" ry="4" />
      <ellipse cx="19" cy="6" rx="3" ry="4" /><ellipse cx="25" cy="12" rx="3" ry="4" />
      <path d="M7 20Q15 6 23 20Q28 29 18 26Q15 25 12 26Q2 29 7 20" />
    </svg>
    <p id="mw-team-phrase" className={closed ? 'note-closed' : ''}>{message}</p>
    {message.length > 60 && <button type="button" aria-controls="mw-team-phrase" aria-expanded={!closed} onClick={() => setClosed(!closed)}>{closed ? '展开全文' : '收起便签'}</button>}
  </div>;
}

type HeadingProps = {
  kind: Scene;
  title: ReactNode;
  children?: ReactNode;
  message?: string | null;
  nextMessage?: (() => void) | undefined;
};

/** 页面共用插画标题。团队标语优先，其他页面只切换各自场景中的内置短句。 */
export function DeskHeading({ kind, title, children, message, nextMessage }: HeadingProps) {
  const [index, setIndex] = useState(0);
  const [compact, setCompact] = useState(false);
  const lines = scenes[kind].lines;
  const long = message && (Array.from(message).length > 10 || /[\r\n]/u.test(message));
  const text = long ? '这句得换张大纸。' : message || lines[index] || lines[0] || '';
  const next = message ? nextMessage : () => setIndex((previous) => (previous + 1) % lines.length);
  const label = message ? '换一句团队标语' : '点一下工位猫，换句吐槽';
  const picture = <DeskScene kind={kind} text={text} />;
  return <div className={`desk-heading desk-${kind}${compact ? ' is-compact' : ''}`}>
    <div className="desk-caption">
      <h1>{title}</h1>
      {children && <div className="desk-subtitle">{children}</div>}
      {message && !long && <span className="desk-short" id="mw-team-phrase">{message}</span>}
    </div>
    {!compact && (next ? <button className="desk-cat" type="button" title={label} aria-label={`${label} · ${text}`} onClick={next}>{picture}</button>
      : <div className="desk-cat">{picture}</div>)}
    <button className="desk-fold" type="button" aria-label={compact ? '展开页头插画' : '收起页头插画'} aria-expanded={!compact} onClick={() => setCompact(!compact)}>
      <Icon name={compact ? 'down' : 'up'} size={15} />
    </button>
    {long && <PaperNote key={message} message={message} />}
  </div>;
}
