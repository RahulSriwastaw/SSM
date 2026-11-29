import React, { useEffect, useState } from 'react';
import { CheckCircle2, Cloud, Copy, HardDrive, Loader2, RefreshCw } from 'lucide-react';
import { socialRequest, testR2BrowserUpload, type R2Status } from '../services/socialApi';
import StorageUsage from './StorageUsage';

type Provider = 'b2' | 'r2';
const STEPS: Record<Provider, string[]> = {
  b2: [
    'Create a free account at backblaze.com (no card needed) and open B2 Cloud Storage.',
    'Buckets → Create a Bucket → a unique name (e.g. “textextract-videos-rahul”), Files: Private → Create. Copy the “Endpoint” shown on the bucket card (s3.….backblazeb2.com).',
    'Application Keys → “Add a New Application Key” (NOT the Master Application Key) → give it a name, access: All (or this bucket), Type of Access: Read and Write → Create.',
    'Copy the new key’s keyID (25 characters, starts with “00…”) and applicationKey (starts with “K00…”). The applicationKey is shown only once.',
  ],
  r2: [
    'Open dash.cloudflare.com → R2 Object Storage (enabling R2 may ask for a card).',
    'Create bucket → give it a name, e.g. “textextract-videos” → Create.',
    'Manage API tokens → Create API token → “Object Read & Write” → choose the bucket → Create.',
    'Copy the Access Key ID and Secret Access Key. The Account ID is on the right side of the R2 page.',
  ],
};
const empty = { accountId: '', endpoint: '', bucket: '', accessKeyId: '', secret: '' };

/** Accounts → Video storage: connect Backblaze B2 or Cloudflare R2 for videos. */
export default function R2StorageSettings({ onNotice }: { onNotice: (text: string) => void }) {
  const origin = window.location.origin;
  const [status, setStatus] = useState<R2Status | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [provider, setProvider] = useState<Provider>('b2');
  const [form, setForm] = useState(empty);
  const [showSecret, setShowSecret] = useState(false);

  const load = () => socialRequest<R2Status>(`/storage/r2?origin=${encodeURIComponent(origin)}`).then(setStatus).catch(e => setError(e.message));
  useEffect(() => { void load(); }, []);

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label); setError('');
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong.'); } finally { setBusy(''); }
  }
  const save = () => run('Checking storage', async () => {
    const saved = await socialRequest<R2Status>('/storage/r2', 'PUT', { ...form, provider, origin });
    setStatus(saved); setForm(f => ({ ...f, secret: '' })); setOpen(false);
    // Storage already works (uploads go through this app). A direct browser upload is faster when the bucket allows it.
    try { setStatus({ ...saved, ...(await testR2BrowserUpload()) }); onNotice(`${saved.providerLabel} connected. New videos upload straight to your bucket.`); }
    catch { onNotice(`${saved.providerLabel} connected. New videos are sent to your bucket through this app.`); }
  });
  const retest = () => run('Testing direct upload', async () => {
    const result = await testR2BrowserUpload();
    setStatus(s => s ? { ...s, ...result } : s); onNotice('Direct browser upload works. New videos go straight to your bucket.');
  });
  const disconnect = () => {
    if (!window.confirm(`Disconnect ${status?.providerLabel}? New videos will be saved on this computer again. Videos already in the bucket stay there, but posts using them need the same bucket connected to publish.`)) return;
    void run('Disconnecting', async () => { await socialRequest('/storage/r2', 'DELETE'); await load(); onNotice('Cloud storage disconnected. New videos are saved on this computer.'); });
  };
  const edit = () => {
    const p = status?.connected ? status.provider : 'b2';
    setProvider(p);
    setForm(status?.connected ? { accountId: status.accountId, endpoint: status.endpoint, bucket: status.bucket, accessKeyId: status.accessKeyId, secret: '' } : empty);
    setError(''); setOpen(true);
  };
  const corsJson = JSON.stringify(status?.corsRules ?? [], null, 2);
  const b2 = provider === 'b2';

  // Storage set on the server (environment) is shared by every user and cannot be changed here.
  if (status?.shared) return (
    <div className="card p-5">
      <div className="flex items-center gap-3">
        <span className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 text-sky-300 bg-sky-400/10 border-sky-400/30"><Cloud className="w-5 h-5" /></span>
        <div className="min-w-0">
          <h2 className="font-semibold">Video storage</h2>
          <p className="text-sm text-ink-3">{status.providerLabel} · bucket <strong className="text-ink-2">{status.bucket}</strong> · <span className="text-success">Shared storage, set up by the server</span>{status.corsReady ? ' · direct upload' : ' · uploads go through the server'}</p>
        </div>
      </div>
      <StorageUsage onNotice={onNotice} readOnly />
    </div>
  );

  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${status?.connected ? 'text-sky-300 bg-sky-400/10 border-sky-400/30' : 'text-ink-2 bg-surface-2 border-line'}`}>{status?.connected ? <Cloud className="w-5 h-5" /> : <HardDrive className="w-5 h-5" />}</span>
          <div className="min-w-0">
            <h2 className="font-semibold">Video storage</h2>
            <p className="text-sm text-ink-3">
              {!status ? 'Loading…' : status.connected
                ? <>{status.providerLabel} · bucket <strong className="text-ink-2">{status.bucket}</strong> · <span className="text-success">Connected</span>{status.corsReady ? ' · direct upload' : ' · uploads go through this app'}</>
                : 'This computer (local disk). Connect Backblaze B2 (free, no card) or Cloudflare R2 to keep videos in the cloud.'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {status?.connected && !status.corsReady && <button className="btn btn-secondary" disabled={!!busy} onClick={retest}><RefreshCw />Test direct upload</button>}
          <button className={`btn ${status?.connected ? 'btn-secondary' : 'btn-primary'}`} disabled={!!busy || !status} onClick={edit}><Cloud />{status?.connected ? 'Edit storage' : 'Connect cloud storage'}</button>
          {status?.connected && <button className="btn btn-secondary" disabled={!!busy} onClick={disconnect}>Disconnect</button>}
        </div>
      </div>
      {status?.connected && !open && <StorageUsage onNotice={onNotice} />}
      {busy && <p role="status" className="text-sm text-ink-3 mt-3 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />{busy}…</p>}
      {error && !open && <p role="alert" className="text-sm text-danger mt-3">{error}</p>}
      {error && !open && status?.connected && !status.corsReady && <CorsHelp json={corsJson} provider={status.provider} />}

      {open && (
        <form className="mt-5 pt-5 border-t border-line grid lg:grid-cols-2 gap-6" onSubmit={e => { e.preventDefault(); void save(); }}>
          <div className="space-y-3">
            <div className="seg" role="tablist" aria-label="Storage provider">
              {(['b2', 'r2'] as Provider[]).map(p => (
                <button key={p} type="button" role="tab" aria-selected={provider === p} className="seg-item" onClick={() => { setProvider(p); setForm(empty); setError(''); }}>
                  {p === 'b2' ? 'Backblaze B2 · free, no card' : 'Cloudflare R2'}
                </button>
              ))}
            </div>
            <ol className="space-y-2 text-sm text-ink-3 list-decimal pl-5">
              {STEPS[provider].map(step => <li key={step}>{step}</li>)}
              <li>Fill in the details here and press <strong className="text-ink-2">Verify &amp; connect</strong>. The app writes, reads and deletes a test file to check access.</li>
            </ol>
          </div>
          <fieldset disabled={!!busy} className="space-y-3">
            {b2
              ? <label className="block"><span className="field-label">S3 Endpoint (bucket card par)</span><input className="input font-mono" required autoComplete="off" spellCheck={false} maxLength={300} value={form.endpoint} onChange={e => setForm({ ...form, endpoint: e.target.value.trim() })} placeholder="s3.us-west-004.backblazeb2.com" /></label>
              : <label className="block"><span className="field-label">Account ID (ya S3 API URL)</span><input className="input font-mono" required autoComplete="off" spellCheck={false} maxLength={300} value={form.accountId} onChange={e => setForm({ ...form, accountId: e.target.value.trim() })} placeholder="32 characters" /></label>}
            <label className="block"><span className="field-label">Bucket name</span><input className="input font-mono" required={b2} autoComplete="off" spellCheck={false} maxLength={63} value={form.bucket} onChange={e => setForm({ ...form, bucket: e.target.value.trim().toLowerCase() })} placeholder="textextract-videos" /></label>
            <label className="block"><span className="field-label">{b2 ? 'keyID' : 'Access Key ID'}</span><input className="input font-mono" required autoComplete="off" spellCheck={false} maxLength={128} value={form.accessKeyId} onChange={e => setForm({ ...form, accessKeyId: e.target.value.trim() })} placeholder={b2 ? '005xxxxxxxxxxxx0000000001' : ''} />
              {b2 && /^[a-f0-9]{12}$/i.test(form.accessKeyId) && <span className="text-xs text-danger block mt-1">This is the Account ID / Master key. Create a new key under Application Keys → “Add a New Application Key” and enter its keyID.</span>}</label>
            <label className="block"><span className="field-label">{b2 ? 'applicationKey' : 'Secret Access Key'}</span><div className="flex gap-2">
              <input className="input font-mono" type="text" name="storage-secret-input" autoComplete="off" spellCheck={false} data-lpignore="true" data-1p-ignore="true" maxLength={256}
                style={showSecret ? undefined : { WebkitTextSecurity: 'disc' } as React.CSSProperties} required={!status?.secretSaved || status.provider !== provider || form.accessKeyId !== status.accessKeyId}
                placeholder={status?.secretSaved && status.provider === provider ? 'Saved securely — leave blank to keep' : ''} value={form.secret} onChange={e => setForm({ ...form, secret: e.target.value.replace(/\s+/g, '') })} />
              <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => setShowSecret(v => !v)}>{showSecret ? 'Hide' : 'Show'}</button></div>
              {b2 && form.secret && !/^K00/.test(form.secret) && <span className="text-xs text-warning block mt-1">A normal application key starts with “K00…”. This may be the Master key or a keyID.</span>}</label>
            <p className="text-xs text-ink-3">Keys are encrypted on the server; the browser only receives short-lived upload links.</p>
            {error && <p role="alert" className="text-sm text-danger">{error}</p>}
            <div className="flex gap-2"><button className="btn btn-primary flex-1">{busy ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}Verify &amp; connect</button><button type="button" className="btn btn-secondary" onClick={() => { setOpen(false); setError(''); }}>Cancel</button></div>
          </fieldset>
        </form>
      )}
    </div>
  );
}

function CorsHelp({ json, provider }: { json: string; provider: Provider }) {
  const [copied, setCopied] = useState(false);
  if (provider === 'b2') return <p className="panel p-3 mt-3 text-sm text-ink-3">Videos still go to your bucket (through this app). For direct browser uploads, the application key needs permission to change bucket settings (an “All buckets” Read and Write key); then save again from Edit storage. This is optional.</p>;
  return (
    <div className="panel p-3 mt-3 text-sm space-y-2">
      <p className="text-ink-2">Videos currently go to your bucket through this app. For direct browser uploads, paste this in Cloudflare → R2 → bucket → <strong>Settings → CORS policy</strong>, then press “Test direct upload”:</p>
      <pre className="bg-canvas border border-line rounded-lg p-3 text-xs overflow-auto max-h-48">{json}</pre>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => { void navigator.clipboard?.writeText(json).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}><Copy />{copied ? 'Copied' : 'Copy CORS rule'}</button>
    </div>
  );
}
