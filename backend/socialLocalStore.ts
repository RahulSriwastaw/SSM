import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { SOCIAL_MAX_VIDEO_BYTES, validateSocialDraft, validateSocialPublish } from '../services/socialMedia.js';

const tables = new Set(['social_images', 'social_r2_configs', 'social_meta_configs', 'social_oauth_sessions', 'social_accounts', 'social_folders', 'social_assets', 'social_posts', 'social_deliveries', 'social_worker_state']);
type Row = Record<string, any>;
export class LocalSocialStore {
  private sqlite: any;
  readonly mediaRoot: string;
  constructor(root: string) {
    fs.mkdirSync(root, { recursive: true });
    this.mediaRoot = path.join(root, 'media'); fs.mkdirSync(this.mediaRoot, { recursive: true });
    const { DatabaseSync } = createRequire(path.join(process.cwd(), 'package.json'))('node:sqlite');
    this.sqlite = new DatabaseSync(path.join(root, 'social.sqlite'), { timeout: 5000 });
    this.sqlite.exec(`pragma busy_timeout=5000; pragma journal_mode=WAL;
      create table if not exists social_records (kind text not null, id text not null, owner text not null, body text not null, primary key(kind,id));
      create index if not exists social_local_owner on social_records(kind,owner);
      drop index if exists social_local_channel; drop index if exists social_local_delivery;
      create unique index if not exists social_local_channel_v2 on social_records(owner,json_extract(body,'$.platform'),json_extract(body,'$.external_id')) where kind='social_accounts';
      create unique index if not exists social_local_delivery_v2 on social_records(json_extract(body,'$.post_id'),json_extract(body,'$.account_id')) where kind='social_deliveries';`);
  }
  close() { this.sqlite.close(); }
  private rows(kind: string): Row[] {
    if (!tables.has(kind)) throw new Error('Unknown social table.');
    return this.sqlite.prepare('select body from social_records where kind=?').all(kind).map((r: any) => JSON.parse(r.body));
  }
  private write(kind: string, row: Row) {
    this.sqlite.prepare('insert into social_records(kind,id,owner,body) values(?,?,?,?) on conflict(kind,id) do update set owner=excluded.owner,body=excluded.body')
      .run(kind, String(row.id), row.owner_uid || '', JSON.stringify(row));
  }
  private owned(kind: string, id: string, owner: string) { return this.rows(kind).find(r => r.id === id && r.owner_uid === owner); }
  private validateReferences(kind: string, row: Row) {
    if (kind !== 'social_worker_state' && !row.owner_uid) throw new Error('Owner required.');
    if (row.folder_id && !this.owned('social_folders', row.folder_id, row.owner_uid)) throw new Error('Folder unavailable.');
    if (row.asset_id && !this.owned('social_assets', row.asset_id, row.owner_uid)) throw new Error('Video unavailable.');
    if (kind === 'social_deliveries' && (!this.owned('social_posts', row.post_id, row.owner_uid) || !this.owned('social_accounts', row.account_id, row.owner_uid))) throw new Error('Destination unavailable.');
  }
  private transaction<T>(fn: () => T): T {
    this.sqlite.exec('begin immediate');
    try { const result = fn(); this.sqlite.exec('commit'); return result; }
    catch (e) { this.sqlite.exec('rollback'); throw e; }
  }
  from(kind: string) {
    if (!tables.has(kind)) throw new Error('Unknown social table.');
    let mode = 'read', payload: Row = {}, fields = '*', max = Infinity, sort = '', ascending = true, conflict = 'id';
    const filters: ((row: Row) => boolean)[] = [];
    let cached: any;
    const execute = () => {
      if (cached) return cached;
      try {
        const run = () => {
          let selected = this.rows(kind).filter(r => filters.every(f => f(r)));
          if (mode === 'insert' || mode === 'upsert') {
            const keys = conflict.split(',');
            const previous = mode === 'upsert' ? this.rows(kind).find(r => keys.every(k => r[k] === payload[k])) : undefined;
            const now = new Date().toISOString();
            const defaults: Row = { id: randomUUID(), created_at: now };
            if (kind === 'social_accounts') Object.assign(defaults, { active: true, username: null });
            if (kind === 'social_assets') Object.assign(defaults, { status: 'uploading', folder_id: null });
            if (kind === 'social_posts') Object.assign(defaults, { state: 'draft', youtube_made_for_kids: null, youtube_tags: null });
            if (kind === 'social_deliveries') Object.assign(defaults, { status: 'queued', attempts: 0, claimed_at: null, error: null, published_at: null, published_url: null });
            const row = { ...defaults, ...previous, ...payload };
            const collision = this.rows(kind).find(r => String(r.id) === String(row.id));
            if (collision && (!previous || collision.owner_uid !== row.owner_uid)) throw new Error('Item already exists.');
            this.validateReferences(kind, row); this.write(kind, row); selected = [row];
          } else if (mode === 'delete') {
            const remove = this.sqlite.prepare('delete from social_records where kind=? and id=? and owner=?');
            for (const row of selected) remove.run(kind, row.id, row.owner_uid);
          } else if (mode === 'update') {
            selected = selected.map(row => {
              const next = { ...row, ...payload };
              if (next.owner_uid !== row.owner_uid) throw new Error('Owner cannot change.');
              this.validateReferences(kind, next); this.write(kind, next); return next;
            });
          }
          if (sort) selected.sort((a, b) => (a[sort] === b[sort] ? 0 : a[sort] < b[sort] ? -1 : 1) * (ascending ? 1 : -1));
          return selected.slice(0, max).map(row => fields === '*' ? row : Object.fromEntries(fields.split(',').map(f => [f, row[f]])));
        };
        cached = { data: mode === 'read' ? run() : this.transaction(run), error: null };
      } catch { cached = { data: null, error: { message: 'Local social data operation failed.', code: 'LOCAL_DATA_ERROR' } }; }
      return cached;
    };
    const query: any = {
      select: (value = '*') => { fields = value; return query; },
      eq: (key: string, value: unknown) => { filters.push(r => r[key] === value); return query; },
      in: (key: string, values: unknown[]) => { filters.push(r => values.includes(r[key])); return query; },
      order: (key: string, opts?: { ascending?: boolean }) => { sort = key; ascending = opts?.ascending !== false; return query; },
      limit: (value: number) => { max = value; return query; },
      insert: (value: Row) => { mode = 'insert'; payload = value; return query; },
      upsert: (value: Row, opts?: { onConflict?: string }) => { mode = 'upsert'; payload = value; conflict = opts?.onConflict || 'id'; return query; },
      delete: () => { mode = 'delete'; return query; },
      update: (value: Row) => { mode = 'update'; payload = value; return query; },
      single: async () => { const r = execute(); return r.error || r.data.length !== 1 ? { data: null, error: r.error || { message: 'Item not found.' } } : { data: r.data[0], error: null }; },
      maybeSingle: async () => { const r = execute(); return { data: r.data?.[0] || null, error: r.error }; },
      then: (resolve: any, reject: any) => Promise.resolve(execute()).then(resolve, reject),
    };
    return query;
  }
  async rpc(name: string, args?: Row) {
    try {
      const data = this.transaction(() => {
        const now = new Date().toISOString();
        if (name === 'social_edit_queued') {
          const post = this.owned('social_posts', args!.p_id, args!.p_owner);
          const deliveries = this.rows('social_deliveries').filter(d => d.post_id === post?.id && d.owner_uid === args!.p_owner);
          if (!post || post.state !== 'submitted' || !deliveries.length || deliveries.some(d => d.status !== 'queued')) throw new Error('Post is no longer editable.');
          const next = { ...post, title: args!.p_title, caption: args!.p_caption, youtube_tags: args!.p_youtube_tags === undefined ? post.youtube_tags ?? null : args!.p_youtube_tags, youtube_made_for_kids: args!.p_youtube_made_for_kids === undefined ? post.youtube_made_for_kids ?? null : args!.p_youtube_made_for_kids, asset_id: args!.p_asset_id, scheduled_at: args!.p_scheduled_at, updated_at: now };
          if (next.asset_id && this.owned('social_assets', next.asset_id, post.owner_uid)?.status !== 'ready') throw new Error('Video unavailable.');
          validateSocialPublish(validateSocialDraft(next), this.rows('social_accounts').filter(a => a.owner_uid === post.owner_uid) as any);
          this.write('social_posts', next);
          for (const delivery of deliveries) this.write('social_deliveries', { ...delivery, scheduled_at: (next as Row).variants?.[delivery.account_id]?.scheduled_at || next.scheduled_at || now });
          return null;
        }
        if (name === 'social_submit') {
          const post = this.owned('social_posts', args!.p_id, args!.p_owner);
          if (!post) throw new Error('Draft unavailable.');
          if (post.state === 'submitted') return null;
          validateSocialPublish(validateSocialDraft(post), this.rows('social_accounts').filter(a => a.owner_uid === args!.p_owner) as any);
          if (post.asset_id && this.owned('social_assets', post.asset_id, post.owner_uid)?.status !== 'ready') throw new Error('Video not ready.');
          for (const account_id of post.account_ids) this.write('social_deliveries', { id: randomUUID(), owner_uid: post.owner_uid, post_id: post.id, account_id, status: 'queued', scheduled_at: post.variants?.[account_id]?.scheduled_at || post.scheduled_at || now,
            attempts: 0, claimed_at: null, published_at: null, published_url: null, error: null, created_at: now });
          this.write('social_posts', { ...post, state: 'submitted', updated_at: now }); return null;
        }
        if (name !== 'social_claim') throw new Error('Unknown queue operation.');
        for (const stale of this.rows('social_deliveries').filter(d => d.status === 'processing' && Date.parse(d.claimed_at) < Date.now() - 300000)) this.write('social_deliveries', { ...stale, status: 'uncertain', error: 'Worker interrupted. Check the channel before reposting.' });
        const next = this.rows('social_deliveries').filter(d => d.status === 'queued' && Date.parse(d.scheduled_at) <= Date.now()).sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))[0];
        if (!next) return [];
        const claimed = { ...next, status: 'processing', claimed_at: now, attempts: next.attempts + 1, error: null }; this.write('social_deliveries', claimed); return [claimed];
      });
      return { data, error: null };
    } catch { return { data: null, error: { message: 'Local publishing queue operation failed.' } }; }
  }
  mediaPath(storagePath: string) { return path.join(this.mediaRoot, createHash('sha256').update(storagePath).digest('hex') + '.mp4'); }
  signMedia(storagePath: string, action: 'upload' | 'read', seconds: number) {
    const secret = process.env.SOCIAL_TOKEN_KEY;
    if (!secret) throw new Error('Local media signing key missing.');
    const payload = Buffer.from(JSON.stringify({ path: storagePath, action, expires: Date.now() + seconds * 1000 })).toString('base64url');
    return payload + '.' + createHmac('sha256', secret).update(payload).digest('hex');
  }
  verifyMedia(token: string, action: 'upload' | 'read') {
    const [payload, signature] = token.split('.');
    if (!payload || !signature || !process.env.SOCIAL_TOKEN_KEY) return null;
    const expected = createHmac('sha256', process.env.SOCIAL_TOKEN_KEY).update(payload).digest('hex');
    if (Buffer.byteLength(signature) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
    try { const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString());
      return parsed.action === action && parsed.expires > Date.now() && typeof parsed.path === 'string' && (this.rows('social_assets').some(a => a.storage_path === parsed.path) || this.rows('social_images').some(i => i.storage_path === parsed.path || i.small_path === parsed.path)) ? parsed.path as string : null;
    } catch { return null; }
  }
  writeMedia(storagePath: string, body: Buffer) {
    const asset = this.rows('social_assets').find(a => a.storage_path === storagePath && a.status === 'uploading');
    if (!asset || body.length !== asset.size || body.length > SOCIAL_MAX_VIDEO_BYTES || body.toString('ascii', 4, 8) !== 'ftyp') throw new Error('Upload a valid MP4 matching the selected file size.');
    fs.writeFileSync(this.mediaPath(storagePath), body, { flag: 'wx', mode: 0o600 });
  }
  readMedia(storagePath: string) { return fs.readFileSync(this.mediaPath(storagePath)); }
  /** Thumbnail images keep their own extension (.jpg / .png) so they are served with the right type. */
  imagePath(storagePath: string) { return path.join(this.mediaRoot, createHash('sha256').update(storagePath).digest('hex') + (storagePath.endsWith('.png') ? '.png' : '.jpg')); }
  writeImage(storagePath: string, body: Buffer) { fs.writeFileSync(this.imagePath(storagePath), body, { mode: 0o600 }); }
  readImage(storagePath: string) { return fs.readFileSync(this.imagePath(storagePath)); }
  /** Writes one uploaded part at its offset; parts may arrive in any order. */
  writeMediaPart(storagePath: string, offset: number, body: Buffer) {
    const asset = this.rows('social_assets').find(a => a.storage_path === storagePath && a.status === 'uploading');
    if (!asset || offset < 0 || offset + body.length > asset.size || asset.size > SOCIAL_MAX_VIDEO_BYTES) throw new Error('Upload a valid MP4 matching the selected file size.');
    if (offset === 0 && body.toString('ascii', 4, 8) !== 'ftyp') throw new Error('This file is not a valid MP4 video.');
    const fd = fs.openSync(this.mediaPath(storagePath), fs.constants.O_WRONLY | fs.constants.O_CREAT, 0o600);
    try { fs.writeSync(fd, body, 0, body.length, offset); } finally { fs.closeSync(fd); }
  }
  removeMedia(storagePath: string) { fs.rmSync(this.mediaPath(storagePath), { force: true }); }
  storage = {
    getBucket: async (_name: string) => ({ data: { public: false }, error: null }),
    from: (_name: string) => ({
      createSignedUploadUrl: async (p: string) => ({ data: { signedUrl: `/api/social/local-upload?token=${this.signMedia(p, 'upload', 600)}` }, error: null }),
      createSignedUrl: async (p: string, seconds: number) => ({ data: { signedUrl: `/api/social/local-media?token=${this.signMedia(p, 'read', seconds)}` }, error: null }),
      info: async (p: string) => { try { return { data: { size: fs.statSync(this.mediaPath(p)).size, contentType: 'video/mp4' }, error: null }; } catch { return { data: null, error: { message: 'Upload not found.' } }; } },
    }),
  };
}
