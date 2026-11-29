import React from 'react';

export interface MetaConnectionChoices {
  id: string; reconnect?: boolean; platform: 'facebook' | 'instagram';
  accounts: { external_id: string; name: string; username: string | null }[];
}
export default function MetaAccountPicker({ choices, selected, onSelect, onSave, busy }: {
  choices: MetaConnectionChoices; selected: string[]; onSelect: (ids: string[]) => void;
  onSave: () => void; busy: boolean;
}) {
  return <div className="space-y-4">
    <p className="text-sm text-ink-3">{choices.platform === 'facebook' ? 'Choose the Facebook Pages to connect.' : 'Choose the linked Instagram Business/Creator accounts to connect.'} Existing connections stay saved. For another Facebook login, switch account on the Meta sign-in screen. Connection does not publish a post.</p>
    {choices.reconnect && <p className="text-sm text-accent">Reconnect this original account to refresh permissions. Your account name and saved post references are preserved.</p>}
    <fieldset disabled={busy} className="space-y-2 max-h-80 overflow-auto" aria-label="Available Meta accounts">
      {choices.accounts.map(a => <label key={a.external_id} className="panel p-3 flex items-center gap-3 cursor-pointer">
        <input type="checkbox" checked={selected.includes(a.external_id)} onChange={e => onSelect(e.target.checked ? [...selected, a.external_id] : selected.filter(id => id !== a.external_id))} />
        <span><span className="block text-sm font-medium">{a.name}</span><span className="text-xs text-ink-3">{a.username ? `@${a.username}` : a.external_id}</span></span>
      </label>)}
    </fieldset>
    <button type="button" className="btn btn-primary w-full" disabled={busy || !selected.length || selected.length > 50} onClick={onSave}>Connect {selected.length || ''} selected account{selected.length === 1 ? '' : 's'}</button>
  </div>;
}
