import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import type { DomainStats } from '../shared/types';
import { formatDuration } from './format';
import { SiteMark } from './Icon';
import { usePopover } from './Popover';
import '../ui-styles/controls.css';

/** 可搜索的网站选择器，按时长排列。 */
export default function SitePicker({ label, value, sites, onChange }: {
  label: string; value: string; sites: DomainStats[]; onChange: (domain: string) => void;
}) {
  const { open, setOpen, close, root, trigger } = usePopover();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const matches = sites.filter(site => site.domain.includes(query.trim().toLowerCase()));
  const at = Math.min(active, matches.length - 1);
  useEffect(() => { if (open) list.current?.children[at]?.scrollIntoView({ block: 'nearest' }); }, [open, at]);
  const choose = (domain: string) => { if (domain !== value) onChange(domain); close(); };
  return <div ref={root} className="site-picker">
    <button ref={trigger} type="button" className="site-trigger" aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}，当前 ${value}`} onClick={() => {
      setQuery(''); setActive(Math.max(0, sites.findIndex(site => site.domain === value))); setOpen(!open);
    }}>
      <SiteMark domain={value} /><span className="web-truncate">{value}</span><ChevronDown size={15} aria-hidden />
    </button>
    {open && <div className="popover site-popover">
      <label className="web-search"><Search size={15} aria-hidden />
        <input autoFocus type="text" role="combobox" aria-expanded aria-autocomplete="list" aria-controls={`${id}list`} aria-activedescendant={matches[at] && `${id}${at}`}
          aria-label="搜索网站" placeholder="搜索网站" spellCheck={false} value={query}
          onChange={e => { setQuery(e.target.value); setActive(0); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') { e.preventDefault(); if (matches[at]) choose(matches[at].domain); }
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            setActive(Math.max(0, Math.min(matches.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))));
          }} />
      </label>
      <ul ref={list} id={`${id}list`} role="listbox" aria-label={label}>
        {matches.map((site, i) => <li key={site.domain} id={`${id}${i}`} role="option" aria-selected={site.domain === value} data-active={i === at}
          onPointerMove={() => setActive(i)} onClick={() => choose(site.domain)}>
          <SiteMark domain={site.domain} /><span className="web-truncate">{site.domain}</span>
          {site.domain === value ? <Check size={14} aria-hidden /> : <small>{formatDuration(site.durationMs, true)}</small>}
        </li>)}
      </ul>
      {!matches.length && <p className="web-empty">没有匹配的网站</p>}
    </div>}
  </div>;
}
