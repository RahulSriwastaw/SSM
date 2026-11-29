import React, { useEffect, useState } from 'react';
import { Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { socialRequest } from '../services/socialApi';

interface Quota { limitGb: number; cleanupAtGb: number; enabled: boolean }
interface Report { usedBytes: number; freedHiddenBytes: number; abortedUploads: number; deleted: { kind: string; name: string; size: number }[]; stillOver: boolean; checkedAt: string }
interface Usage { usedBytes: number; objects: number; quota: Quota; lastCleanup: Report | null }
const GB = 1024 ** 3;
const gb = (n: number) => n >= GB ? `${(n / GB).toFixed(2)} GB` : `${Math.round(n / 1024 / 1024)} MB`;

/**
 * Cloud storage usage against the free limit, with the automatic clean-up rule:
 * at the clean-up point the oldest videos no scheduled, sending or draft post needs are deleted.
 */
export default function StorageUsage({ onNotice, readOnly = false }: { onNotice: (text: string) => void; readOnly?: boolean }) {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [form, setForm] = useState<Quota | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const load = () => socialRequest<Usage>('/storage/r2/usage').then(u => { setUsage(u); setForm(u.quota); }).catch(e => setError(e.message));
  useEffect(() => { void load(); }, []);
  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label); setError('');
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong.'); } finally { setBusy(''); }
  }
  if (!usage || !form) return <p className="text-xs text-ink-3 mt-4 flex items-center gap-2">{error || <><Loader2 className="w-3.5 h-3.5 animate-spin" />Reading storage usage…</>}</p>;

  const limit = usage.quota.limitGb * GB, at = usage.quota.cleanupAtGb * GB, pct = Math.min(100, usage.usedBytes / limit * 100);
  const tone = usage.usedBytes >= at ? 'bg-danger' : usage.usedBytes >= at * 0.85 ? 'bg-warning' : 'bg-success';
  const last = usage.lastCleanup;
  const changed = form.limitGb !== usage.quota.limitGb || form.cleanupAtGb !== usage.quota.cleanupAtGb || form.enabled !== usage.quota.enabled;

  return (
    <div className="mt-4 pt-4 border-t border-line space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm"><strong>{gb(usage.usedBytes)}</strong> <span className="text-ink-3">of {usage.quota.limitGb} GB free plan used · {usage.objects} files</span></p>
        <div className="flex gap-1.5">
          <button type="button" className="btn btn-ghost btn-xs" disabled={!!busy} onClick={() => void run('Refreshing', load)}><RefreshCw />Refresh</button>
          {!readOnly && <button type="button" className="btn btn-secondary btn-xs" disabled={!!busy} onClick={() => {
            if (!window.confirm(`Clean up now? This removes hidden old file versions and unfinished uploads, then deletes the oldest videos no scheduled, sending or draft post needs until usage is below ${Math.max(0, usage.quota.cleanupAtGb - 1)} GB.`)) return;
            void run('Cleaning up', async () => {
              const r = await socialRequest<Report>('/storage/r2/cleanup', 'POST', { force: true });
              await load();
              onNotice(r.deleted.length ? `Clean-up deleted ${r.deleted.length} old file${r.deleted.length === 1 ? '' : 's'} (${gb(r.deleted.reduce((s, d) => s + d.size, 0))}). Now using ${gb(r.usedBytes)}.` : `Nothing needed deleting. Now using ${gb(r.usedBytes)}.`);
            });
          }}><Trash2 />Clean up now</button>}
        </div>
      </div>
      <div className="relative h-2.5 rounded-full bg-surface-3 overflow-hidden" role="meter" aria-valuemin={0} aria-valuemax={usage.quota.limitGb} aria-valuenow={Number((usage.usedBytes / GB).toFixed(2))} aria-label="Storage used">
        <div className={`h-full ${tone} transition-all`} style={{ width: `${pct}%` }} />
        <div className="absolute top-0 bottom-0 w-0.5 bg-ink/70" style={{ left: `${Math.min(100, at / limit * 100)}%` }} title={`Clean-up at ${usage.quota.cleanupAtGb} GB`} />
      </div>
      <p className="text-xs text-ink-3">{usage.quota.enabled
        ? <>At <strong className="text-ink-2">{usage.quota.cleanupAtGb} GB</strong>, the oldest videos that no scheduled, sending or draft post needs are deleted automatically until usage is below {Math.max(0, usage.quota.cleanupAtGb - 1)} GB. Checked after every upload and every 30 minutes.</>
        : 'Automatic clean-up is off. Storage above the free limit may be charged by your provider.'}</p>
      {!readOnly && <div className="flex flex-wrap items-end gap-3">
        <label className="block"><span className="field-label">Free limit (GB)</span><input type="number" min={1} max={10000} step={1} className="input w-28" value={form.limitGb} onChange={e => setForm({ ...form, limitGb: Number(e.target.value) })} /></label>
        <label className="block"><span className="field-label">Clean up at (GB)</span><input type="number" min={0.5} step={0.5} className="input w-28" value={form.cleanupAtGb} onChange={e => setForm({ ...form, cleanupAtGb: Number(e.target.value) })} /></label>
        <label className="flex items-center gap-2 text-sm h-[34px]"><input type="checkbox" className="accent-orange-500" checked={form.enabled} onChange={e => setForm({ ...form, enabled: e.target.checked })} />Automatic clean-up</label>
        {changed && <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => void run('Saving', async () => { await socialRequest('/storage/r2/quota', 'PUT', form); await load(); onNotice('Clean-up settings saved.'); })}>Save</button>}
      </div>}
      {last && <p className="text-[11px] text-ink-3">Last check {new Date(last.checkedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}{last.deleted.length ? ` · deleted ${last.deleted.length} file${last.deleted.length === 1 ? '' : 's'}` : ''}{last.freedHiddenBytes ? ` · freed ${gb(last.freedHiddenBytes)} of hidden versions` : ''}{last.abortedUploads ? ` · removed ${last.abortedUploads} unfinished upload${last.abortedUploads === 1 ? '' : 's'}` : ''}{last.stillOver ? ' · still above the clean-up point: everything left is in use' : ''}.</p>}
      {busy && <p className="text-xs text-ink-3 flex items-center gap-1.5"><Loader2 className="w-3 h-3 animate-spin" />{busy}…</p>}
      {error && <p className="text-xs text-danger" role="alert">{error}</p>}
    </div>
  );
}
