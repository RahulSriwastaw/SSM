import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckSquare, ChevronDown, FolderOpen, Search, Square, X } from 'lucide-react';
import PlatformIcon from './PlatformIcon';
import { SOCIAL_PLATFORMS, type SocialAccount, type SocialFolder } from '../services/socialMedia';

const label = (platform: string) => SOCIAL_PLATFORMS.find(p => p.id === platform)?.label || platform;

/** A checkbox that can also show "some selected". */
function TriCheckbox({ checked, partial, disabled, onChange, ariaLabel }: { checked: boolean; partial: boolean; disabled?: boolean; onChange: () => void; ariaLabel: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = partial && !checked; }, [partial, checked]);
  return <input ref={ref} type="checkbox" className="accent-orange-500 shrink-0" checked={checked} disabled={disabled} onChange={onChange} aria-label={ariaLabel} onClick={e => e.stopPropagation()} />;
}

/**
 * Choose destination accounts: search, select all / none / invert, a whole platform at once,
 * a folder's default channels, or one by one. Accounts are grouped by platform; groups can collapse.
 */
export default function ChannelPicker({ accounts, folders, selected, onChange, disabled = false }: {
  accounts: SocialAccount[]; folders: SocialFolder[]; selected: string[]; onChange: (ids: string[]) => void; disabled?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [onlySelected, setOnlySelected] = useState(false);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const chosen = new Set(selected);
  const q = query.trim().toLowerCase();
  const visible = accounts.filter(a => (!onlySelected || chosen.has(a.id)) && (!q || `${a.name} ${a.username || ''} ${a.external_id} ${label(a.platform)}`.toLowerCase().includes(q)));
  const groups = useMemo(() => SOCIAL_PLATFORMS.map(p => ({ platform: p.id, items: visible.filter(a => a.platform === p.id) })).filter(g => g.items.length), [visible]);
  const set = (ids: Iterable<string>) => onChange([...new Set(ids)]);
  const toggleMany = (ids: string[], on: boolean) => set(on ? [...selected, ...ids] : selected.filter(id => !ids.includes(id)));
  const usableFolders = folders.filter(f => f.account_ids.some(id => accounts.some(a => a.id === id)));

  return (
    <div className="space-y-2.5">
      {/* Toolbar */}
      <div className="flex items-center gap-2">
        <label className="input-group h-9 flex-1 min-w-0"><Search className="w-4 h-4 text-ink-3 shrink-0" /><input className="bg-transparent flex-1 min-w-0 outline-none text-sm" placeholder={`Search ${accounts.length} channels…`} value={query} onChange={e => setQuery(e.target.value)} aria-label="Search channels" />{query && <button type="button" aria-label="Clear search" onClick={() => setQuery('')}><X className="w-3.5 h-3.5 text-ink-3" /></button>}</label>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className="btn btn-secondary btn-xs" disabled={disabled} onClick={() => toggleMany(visible.map(a => a.id), true)}><CheckSquare />{q || onlySelected ? 'Select shown' : 'Select all'}</button>
        <button type="button" className="btn btn-secondary btn-xs" disabled={disabled || !selected.length} onClick={() => q ? toggleMany(visible.map(a => a.id), false) : onChange([])}><Square />{q ? 'Unselect shown' : 'Clear'}</button>
        <button type="button" className="btn btn-ghost btn-xs" disabled={disabled} onClick={() => set(accounts.filter(a => !chosen.has(a.id)).map(a => a.id))} title="Select the unselected and unselect the selected">Invert</button>
        {usableFolders.length > 0 && <label className="relative inline-flex items-center">
          <FolderOpen className="w-3.5 h-3.5 absolute left-2 text-ink-3 pointer-events-none" />
          <select className="select select-sm h-6 pl-7 pr-6 text-[11.5px] w-auto" disabled={disabled} value="" onChange={e => { const f = folders.find(x => x.id === e.target.value); if (f) set([...selected, ...f.account_ids.filter(id => accounts.some(a => a.id === id))]); }} aria-label="Add a folder's default channels">
            <option value="">Add folder channels…</option>
            {usableFolders.map(f => <option key={f.id} value={f.id}>{f.name} ({f.account_ids.length})</option>)}
          </select>
        </label>}
        <label className="ml-auto flex items-center gap-1.5 text-xs text-ink-3 cursor-pointer select-none"><input type="checkbox" className="accent-orange-500" checked={onlySelected} onChange={e => setOnlySelected(e.target.checked)} />Selected only</label>
      </div>
      <p className="text-xs text-ink-3"><strong className="text-ink">{selected.length}</strong> of {accounts.length} selected{selected.length > 0 && ` · ${SOCIAL_PLATFORMS.map(p => [p.label, accounts.filter(a => a.platform === p.id && chosen.has(a.id)).length] as const).filter(([, n]) => n).map(([l, n]) => `${n} ${l}`).join(', ')}`}</p>

      {/* Grouped list */}
      <div className="rounded-lg border border-line divide-y divide-line max-h-[420px] overflow-y-auto">
        {groups.map(({ platform, items }) => {
          const ids = items.map(a => a.id), count = ids.filter(id => chosen.has(id)).length, open = !closed[platform] || !!q;
          return (
            <div key={platform}>
              <div className="flex items-center gap-2.5 px-3 h-10 bg-surface-2/60 sticky top-0 z-[1] cursor-pointer" onClick={() => setClosed(c => ({ ...c, [platform]: !c[platform] }))}>
                <TriCheckbox checked={count === ids.length} partial={count > 0} disabled={disabled} onChange={() => toggleMany(ids, count !== ids.length)} ariaLabel={`Select all ${label(platform)}`} />
                <PlatformIcon platform={platform} size={18} />
                <span className="text-[13px] font-semibold flex-1">{label(platform)}</span>
                <span className="text-xs text-ink-3">{count}/{ids.length}</span>
                <ChevronDown className={`w-4 h-4 text-ink-3 transition-transform ${open ? '' : '-rotate-90'}`} />
              </div>
              {open && items.map(a => (
                <label key={a.id} title={`${a.name} · ${label(a.platform)} · ID ${a.external_id}`} className={`flex items-center gap-2.5 px-3 py-2 cursor-pointer transition-colors ${chosen.has(a.id) ? 'bg-accent/[0.06]' : 'hover:bg-surface-2/50'}`}>
                  <input type="checkbox" className="accent-orange-500 shrink-0" disabled={disabled} checked={chosen.has(a.id)} onChange={() => toggleMany([a.id], !chosen.has(a.id))} />
                  <span className="min-w-0 flex-1 text-sm truncate">{a.name}</span>
                  {a.username && <span className="text-[11px] text-ink-3 truncate max-w-[40%]">@{a.username}</span>}
                </label>
              ))}
            </div>
          );
        })}
        {!groups.length && <p className="p-4 text-sm text-ink-3 text-center">{q ? `No channel matches “${query}”.` : onlySelected ? 'No channels selected yet.' : 'No connected channels.'}</p>}
      </div>
    </div>
  );
}
