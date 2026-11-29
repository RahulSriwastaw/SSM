import React, { useState } from 'react';

export interface MetaSetupStatus {
  appName?: string; verifiedAt?: string | null; ready: boolean; appId: string; secretSaved: boolean; redirect: string; graphVersion: string; loginConfigId: string;
}
export interface MetaSetupInput { appId: string; secret: string; redirect: string; graphVersion: string; loginConfigId: string }

export default function MetaAppSettings({ settings, callbackUrl, busy, onSave, connectPlatform, onUseToken }: {
  settings: MetaSetupStatus; callbackUrl: string; busy: boolean;
  onSave: (value: MetaSetupInput) => void; connectPlatform?: 'facebook' | 'instagram' | null;
  onUseToken?: (token: string) => void;
}) {
  const [form, setForm] = useState<MetaSetupInput>({ appId: settings.appId, secret: '', redirect: settings.redirect || callbackUrl, graphVersion: settings.graphVersion || 'v27.0', loginConfigId: settings.loginConfigId });
  const update = (patch: Partial<MetaSetupInput>) => setForm(value => ({ ...value, ...patch }));
  const [showSecret, setShowSecret] = useState(false);
  const secretOk = /^[0-9a-f]{32}$/i.test(form.secret);
  return <form className="space-y-4" onSubmit={e => { e.preventDefault(); onSave(form); }}>
    <p className="text-sm text-ink-3">Save your Meta app setup once, then connect multiple Facebook Pages and linked Instagram accounts.</p>
    <p className="text-xs text-ink-3"><a className="text-accent" href="https://developers.facebook.com/apps/" target="_blank" rel="noreferrer">Meta Developer Dashboard</a> → your app → App settings → Basic: copy the App ID and the App Secret of the same app. An Instagram account ID, Facebook Page ID or Business ID will not work here.</p>
    {settings.appName && <p className="text-xs text-success">Verified Meta app: {settings.appName}</p>}
    <fieldset disabled={busy} className="space-y-4">
      <label className="block"><span className="field-label">Meta App ID (App settings → Basic)</span><input className="input" inputMode="numeric" pattern="[0-9]+" required maxLength={40} autoComplete="off" value={form.appId} onChange={e => update({ appId: e.target.value })} /></label>
      <div><label className="block"><span className="field-label">Meta App Secret (32 characters — not an EAA… access token)</span>
        {/* A text input masked with CSS: browsers do not autofill saved passwords/tokens into it. */}
        <div className="flex gap-2"><input className="input font-mono" type="text" name="meta-app-secret-input" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-lpignore="true" data-1p-ignore="true"
          style={showSecret ? undefined : { WebkitTextSecurity: 'disc' } as React.CSSProperties} required={!settings.secretSaved || form.appId !== settings.appId} maxLength={512} value={form.secret}
          placeholder={settings.secretSaved ? 'Saved securely — leave blank to keep' : 'Paste App Secret'} onChange={e => update({ secret: e.target.value.replace(/\s+/g, '') })} />
          <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => setShowSecret(v => !v)}>{showSecret ? 'Hide' : 'Show'}</button>
          {form.secret && <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => update({ secret: '' })}>Clear</button>}</div></label>
        {form.secret && <p className={`text-xs mt-1 ${secretOk ? 'text-success' : 'text-danger'}`}>{form.secret.length} characters{secretOk ? ' — looks like an App Secret.' : /^(EAA|IGA|IGQ)/.test(form.secret) ? ' — this is an access token (EAA…), not an App Secret. Clear it and copy the secret from App settings → Basic → App Secret → Show.' : ' — an App Secret is exactly 32 characters (0-9, a-f). Clear it and paste again.'}</p>}
        {onUseToken && /^EAA[A-Za-z0-9]{40,}$/.test(form.secret) && <button type="button" className="btn btn-primary btn-sm w-full mt-2" onClick={() => onUseToken(form.secret)}>This is a Page access token — connect Facebook/Instagram with it</button>}
      </div>
      {settings.secretSaved && <p className="text-xs text-success">App Secret saved securely. Existing secret is never displayed.</p>}
      <label className="block"><span className="field-label">Callback URL</span><input className="input" type="url" required maxLength={2000} value={form.redirect} onChange={e => update({ redirect: e.target.value })} onFocus={e => e.target.select()} /></label>
      <p className="text-xs text-ink-3">Add this exact URL in Meta Developer Dashboard → Facebook Login settings → Valid OAuth redirect URIs.</p>
      <details className="panel p-3 space-y-3"><summary className="text-sm cursor-pointer">Advanced settings</summary>
        <label className="block"><span className="field-label">Graph API version</span><input className="input" required pattern="v[0-9]+\.0" maxLength={10} value={form.graphVersion} onChange={e => update({ graphVersion: e.target.value })} /></label>
        <label className="block"><span className="field-label">Login configuration ID (optional)</span><input className="input" inputMode="numeric" pattern="[0-9]*" maxLength={40} value={form.loginConfigId} onChange={e => update({ loginConfigId: e.target.value })} /><span className="text-xs text-ink-3">Facebook Login for Business configuration using User access tokens.</span></label>
      </details>
    </fieldset>
    <button className="btn btn-primary w-full" disabled={busy}>{connectPlatform ? `Save & connect ${connectPlatform === 'facebook' ? 'Facebook' : 'Instagram'}` : 'Verify & save Meta setup'}</button>
  </form>;
}
