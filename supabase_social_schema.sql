-- Run once in the Supabase SQL editor. Firebase users access this module only via
-- authenticated server routes. No browser role may read tokens or queue records.
create table if not exists public.social_accounts (
  id uuid primary key default gen_random_uuid(), owner_uid text not null,
  platform text not null check (platform in ('telegram','youtube','facebook','instagram','discord','linkedin')), name text not null,
  external_id text not null, username text, token_enc text not null, active boolean not null default true,
  created_at timestamptz not null default now(), unique(owner_uid, platform, external_id), unique(id, owner_uid)
);
alter table public.social_accounts drop constraint if exists social_accounts_platform_check;
alter table public.social_accounts add constraint social_accounts_platform_check check (platform in ('telegram','youtube','facebook','instagram','discord','linkedin'));

create table if not exists public.social_meta_configs (
  id text primary key, owner_uid text not null unique, payload_enc text not null, updated_at timestamptz not null default now()
);
alter table public.social_meta_configs enable row level security;
revoke all on public.social_meta_configs from public, anon, authenticated;
grant all on public.social_meta_configs to service_role;

create table if not exists public.social_oauth_sessions (
  id uuid primary key, owner_uid text not null, platform text not null check(platform in ('facebook','instagram')),
  status text not null check(status in ('started','exchanging','choosing','saving','completed','failed')),
  payload_enc text not null default '', expires_at timestamptz not null, created_at timestamptz not null default now()
);
alter table public.social_oauth_sessions enable row level security;
revoke all on public.social_oauth_sessions from public, anon, authenticated;
grant all on public.social_oauth_sessions to service_role;
create index if not exists social_oauth_owner on public.social_oauth_sessions(owner_uid, expires_at);

create table if not exists public.social_folders (
  id uuid primary key default gen_random_uuid(), owner_uid text not null, name text not null,
  account_ids uuid[] not null default '{}', created_at timestamptz not null default now(), unique(id, owner_uid)
);
create table if not exists public.social_assets (
  id uuid primary key default gen_random_uuid(), owner_uid text not null, name text not null,
  storage_path text not null unique, size bigint not null check(size > 0 and size <= 20971520),
  folder_id uuid, status text not null default 'uploading' check(status in ('uploading','ready')),
  created_at timestamptz not null default now(), unique(id, owner_uid),
  foreign key(folder_id, owner_uid) references public.social_folders(id, owner_uid)
);
create table if not exists public.social_posts (
  id uuid primary key default gen_random_uuid(), owner_uid text not null, title text not null,
  caption text not null default '', transcript text not null default '', folder_id uuid, asset_id uuid,
  account_ids uuid[] not null default '{}', scheduled_at timestamptz,
  state text not null default 'draft' check(state in ('draft','submitted')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique(id, owner_uid),
  foreign key(folder_id, owner_uid) references public.social_folders(id, owner_uid),
  foreign key(asset_id, owner_uid) references public.social_assets(id, owner_uid)
);
create table if not exists public.social_deliveries (
  id uuid primary key default gen_random_uuid(), owner_uid text not null, post_id uuid not null, account_id uuid not null,
  status text not null default 'queued' check(status in ('queued','processing','published','failed','uncertain','cancelled')),
  scheduled_at timestamptz not null, attempts int not null default 0, claimed_at timestamptz,
  published_at timestamptz, published_url text, error text, created_at timestamptz not null default now(),
  unique(post_id, account_id),
  foreign key(post_id, owner_uid) references public.social_posts(id, owner_uid),
  foreign key(account_id, owner_uid) references public.social_accounts(id, owner_uid)
);
alter table public.social_posts add column if not exists youtube_made_for_kids boolean;
alter table public.social_posts add column if not exists youtube_tags text[];

create index if not exists social_due on public.social_deliveries(scheduled_at) where status = 'queued';
create index if not exists social_posts_owner on public.social_posts(owner_uid, created_at desc);
create index if not exists social_deliveries_owner on public.social_deliveries(owner_uid, created_at desc);
create table if not exists public.social_worker_state (id int primary key check(id=1), last_run_at timestamptz not null);
alter table public.social_worker_state enable row level security;
revoke all on public.social_worker_state from anon, authenticated;
grant all on public.social_worker_state to service_role;
alter table public.social_accounts enable row level security;
alter table public.social_folders enable row level security;
alter table public.social_assets enable row level security;
alter table public.social_posts enable row level security;
alter table public.social_deliveries enable row level security;
revoke all on public.social_accounts, public.social_folders, public.social_assets, public.social_posts, public.social_deliveries from anon, authenticated;
grant all on public.social_accounts, public.social_folders, public.social_assets, public.social_posts, public.social_deliveries to service_role;

-- One transaction locks the draft, validates ownership and creates all deliveries.
create or replace function public.social_submit(p_owner text, p_id uuid)
returns void language plpgsql security invoker set search_path = public as $$
declare p public.social_posts; a uuid;
begin
  select * into p from public.social_posts where id = p_id and owner_uid = p_owner for update;
  if not found then raise exception 'Draft not found'; end if;
  if p.state = 'submitted' then return; end if; -- repeated submit is idempotent
  if length(trim(p.title)) = 0 or cardinality(p.account_ids) = 0 or (length(trim(p.caption)) = 0 and p.asset_id is null) then raise exception 'Incomplete draft'; end if;
  if p.scheduled_at is not null and p.scheduled_at <= now() then raise exception 'Choose a future schedule time'; end if;
  if p.asset_id is not null then
    if length(p.caption) > 4096 or (length(p.caption) > 1024 and exists(select 1 from public.social_accounts where id=any(p.account_ids) and owner_uid=p_owner and platform='telegram')) then raise exception 'Video caption exceeds destination limit'; end if;
    if not exists(select 1 from public.social_assets where id=p.asset_id and owner_uid=p_owner and status='ready') then raise exception 'Video is not ready'; end if;
  elsif length(p.caption) > 4096 then raise exception 'Caption too long'; end if;
  foreach a in array p.account_ids loop
    if not exists(select 1 from public.social_accounts where id=a and owner_uid=p_owner and active and platform in ('telegram','youtube','facebook','instagram','discord','linkedin')) then raise exception 'Account unavailable'; end if;
    if exists(select 1 from public.social_accounts where id=a and platform='discord') and length(p.caption)>2000 then raise exception 'Discord message too long'; end if;
    if exists(select 1 from public.social_accounts where id=a and platform='linkedin') and length(p.caption)>3000 then raise exception 'LinkedIn post too long'; end if;
    if exists(select 1 from public.social_accounts where id=a and platform in ('youtube','instagram')) and p.asset_id is null then raise exception 'Video required'; end if;
    if exists(select 1 from public.social_accounts where id=a and platform='instagram') and length(p.caption)>2200 then raise exception 'Instagram caption too long'; end if;
    if exists(select 1 from public.social_accounts where id=a and platform='youtube') and (length(p.title)>100 or p.youtube_made_for_kids is null) then raise exception 'YouTube title or audience missing'; end if;
    insert into public.social_deliveries(owner_uid,post_id,account_id,scheduled_at) values(p_owner,p.id,a,coalesce(nullif(p.variants->(a::text)->>'scheduled_at','')::timestamptz,p.scheduled_at,now()));
  end loop;
  update public.social_posts set state='submitted', updated_at=now() where id=p.id;
end $$;

-- Claim one delivery at a time; overlapping workers never send the same row.
-- A worker lost after a network send leaves an uncertain result, never auto-resends.
create or replace function public.social_claim()
returns setof public.social_deliveries language plpgsql security invoker set search_path = public as $$
begin
  update public.social_deliveries set status='uncertain', error='Worker interrupted. Check the channel before creating another post.'
    where status='processing' and claimed_at < now()-interval '5 minutes';
  return query update public.social_deliveries d set status='processing',claimed_at=now(),attempts=d.attempts+1,error=null
    where d.id=(select id from public.social_deliveries where status='queued' and scheduled_at<=now() order by scheduled_at for update skip locked limit 1)
    returning d.*;
end $$;
revoke all on function public.social_submit(text,uuid), public.social_claim() from public, anon, authenticated;
grant execute on function public.social_submit(text,uuid), public.social_claim() to service_role;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('social-media','social-media',false,20971520,array['video/mp4']) on conflict(id) do nothing;
-- Atomic queued-post editing: lock deliveries so a worker cannot claim during an edit.
create or replace function public.social_edit_queued(p_owner text, p_id uuid, p_title text, p_caption text, p_scheduled_at timestamptz)
returns void language plpgsql security invoker set search_path = public as $$
declare p public.social_posts; n integer;
begin
  select * into p from public.social_posts where id=p_id and owner_uid=p_owner for update;
  if not found or p.state <> 'submitted' then raise exception 'Post unavailable'; end if;
  perform id from public.social_deliveries where post_id=p_id and owner_uid=p_owner order by id for update;
  select count(*) into n from public.social_deliveries where post_id=p_id and owner_uid=p_owner;
  if n=0 or exists(select 1 from public.social_deliveries where post_id=p_id and owner_uid=p_owner and status<>'queued') then raise exception 'Post no longer queued'; end if;
  if length(trim(p_title))=0 or length(p_title)>200 or length(p_caption)>(case when p.asset_id is null then 4096 else 1024 end) or (p.asset_id is null and length(trim(p_caption))=0) or (p_scheduled_at is not null and p_scheduled_at<=now()) then raise exception 'Invalid post'; end if;
  update public.social_posts set title=p_title,caption=p_caption,scheduled_at=p_scheduled_at,updated_at=now() where id=p_id and owner_uid=p_owner;
  update public.social_deliveries d set scheduled_at=coalesce(nullif((select sp.variants->(d.account_id::text)->>'scheduled_at' from public.social_posts sp where sp.id=p_id),'')::timestamptz,p_scheduled_at,now()) where post_id=p_id and owner_uid=p_owner;
end $$;
revoke all on function public.social_edit_queued(text,uuid,text,text,timestamptz) from public, anon, authenticated;
grant execute on function public.social_edit_queued(text,uuid,text,text,timestamptz) to service_role;
create or replace function public.social_edit_queued(p_owner text, p_id uuid, p_title text, p_caption text, p_asset_id uuid, p_scheduled_at timestamptz)
returns void language plpgsql security invoker set search_path = public as $$
declare p public.social_posts; n integer;
begin
  select * into p from public.social_posts where id=p_id and owner_uid=p_owner for update;
  if not found or p.state <> 'submitted' then raise exception 'Post unavailable'; end if;
  perform id from public.social_deliveries where post_id=p_id and owner_uid=p_owner order by id for update;
  select count(*) into n from public.social_deliveries where post_id=p_id and owner_uid=p_owner;
  if n=0 or exists(select 1 from public.social_deliveries where post_id=p_id and owner_uid=p_owner and status<>'queued') then raise exception 'Post no longer queued'; end if;
  if p_asset_id is not null and not exists(select 1 from public.social_assets where id=p_asset_id and owner_uid=p_owner and status='ready') then raise exception 'Video unavailable'; end if;
  if length(trim(p_title))=0 or length(p_title)>200 or length(p_caption)>(case when p_asset_id is not null and exists(select 1 from public.social_accounts where id=any(p.account_ids) and owner_uid=p_owner and platform='telegram') then 1024 when exists(select 1 from public.social_accounts where id=any(p.account_ids) and owner_uid=p_owner and platform='discord') then 2000 when exists(select 1 from public.social_accounts where id=any(p.account_ids) and owner_uid=p_owner and platform='instagram') then 2200 when exists(select 1 from public.social_accounts where id=any(p.account_ids) and owner_uid=p_owner and platform='linkedin') then 3000 else 4096 end) or (p_asset_id is null and length(trim(p_caption))=0) or (p_scheduled_at is not null and p_scheduled_at<=now()) then raise exception 'Invalid post'; end if;
  update public.social_posts set title=p_title,caption=p_caption,asset_id=p_asset_id,scheduled_at=p_scheduled_at,updated_at=now() where id=p_id and owner_uid=p_owner;
  update public.social_deliveries d set scheduled_at=coalesce(nullif((select sp.variants->(d.account_id::text)->>'scheduled_at' from public.social_posts sp where sp.id=p_id),'')::timestamptz,p_scheduled_at,now()) where post_id=p_id and owner_uid=p_owner;
end $$;
revoke all on function public.social_edit_queued(text,uuid,text,text,uuid,timestamptz) from public, anon, authenticated;
grant execute on function public.social_edit_queued(text,uuid,text,text,uuid,timestamptz) to service_role;

-- Audience-aware queue editing; applies atomically before any delivery starts.
create or replace function public.social_edit_queued(p_owner text, p_id uuid, p_title text, p_caption text, p_asset_id uuid, p_scheduled_at timestamptz, p_youtube_made_for_kids boolean)
returns void language plpgsql security invoker set search_path = public as $$
declare p public.social_posts; n integer;
begin
  select * into p from public.social_posts where id=p_id and owner_uid=p_owner for update;
  if not found or p.state <> 'submitted' then raise exception 'Post unavailable'; end if;
  perform id from public.social_deliveries where post_id=p_id and owner_uid=p_owner order by id for update;
  select count(*) into n from public.social_deliveries where post_id=p_id and owner_uid=p_owner;
  if n=0 or exists(select 1 from public.social_deliveries where post_id=p_id and owner_uid=p_owner and status<>'queued') then raise exception 'Post no longer queued'; end if;
  if p_asset_id is not null and not exists(select 1 from public.social_assets where id=p_asset_id and owner_uid=p_owner and status='ready') then raise exception 'Video unavailable'; end if;
  if length(trim(p_title))=0 or length(p_title)>200 or length(p_caption)>(case when p_asset_id is not null and exists(select 1 from public.social_accounts where id=any(p.account_ids) and owner_uid=p_owner and platform='telegram') then 1024 when exists(select 1 from public.social_accounts where id=any(p.account_ids) and owner_uid=p_owner and platform='discord') then 2000 when exists(select 1 from public.social_accounts where id=any(p.account_ids) and owner_uid=p_owner and platform='instagram') then 2200 when exists(select 1 from public.social_accounts where id=any(p.account_ids) and owner_uid=p_owner and platform='linkedin') then 3000 else 4096 end) or (p_asset_id is null and length(trim(p_caption))=0) or (p_scheduled_at is not null and p_scheduled_at<=now()) then raise exception 'Invalid post'; end if;
  update public.social_posts set title=p_title,caption=p_caption,asset_id=p_asset_id,youtube_made_for_kids=p_youtube_made_for_kids,scheduled_at=p_scheduled_at,updated_at=now() where id=p_id and owner_uid=p_owner;
  update public.social_deliveries d set scheduled_at=coalesce(nullif((select sp.variants->(d.account_id::text)->>'scheduled_at' from public.social_posts sp where sp.id=p_id),'')::timestamptz,p_scheduled_at,now()) where post_id=p_id and owner_uid=p_owner;
end $$;
revoke all on function public.social_edit_queued(text,uuid,text,text,uuid,timestamptz,boolean) from public, anon, authenticated;
grant execute on function public.social_edit_queued(text,uuid,text,text,uuid,timestamptz,boolean) to service_role;

-- Tags-aware editing preserves metadata atomically with the queued post.
create or replace function public.social_edit_queued(p_owner text, p_id uuid, p_title text, p_caption text, p_asset_id uuid, p_scheduled_at timestamptz, p_youtube_made_for_kids boolean, p_youtube_tags text[])
returns void language plpgsql security invoker set search_path = public as $$
declare p public.social_posts; n integer;
begin
  select * into p from public.social_posts where id=p_id and owner_uid=p_owner for update;
  if not found or p.state <> 'submitted' then raise exception 'Post unavailable'; end if;
  perform id from public.social_deliveries where post_id=p_id and owner_uid=p_owner order by id for update;
  select count(*) into n from public.social_deliveries where post_id=p_id and owner_uid=p_owner;
  if n=0 or exists(select 1 from public.social_deliveries where post_id=p_id and owner_uid=p_owner and status<>'queued') then raise exception 'Post no longer queued'; end if;
  if p_asset_id is not null and not exists(select 1 from public.social_assets where id=p_asset_id and owner_uid=p_owner and status='ready') then raise exception 'Video unavailable'; end if;
  if length(trim(p_title))=0 or length(p_title)>200 or length(p_caption)>(case when p_asset_id is not null and exists(select 1 from public.social_accounts where id=any(p.account_ids) and owner_uid=p_owner and platform='telegram') then 1024 when exists(select 1 from public.social_accounts where id=any(p.account_ids) and owner_uid=p_owner and platform='discord') then 2000 when exists(select 1 from public.social_accounts where id=any(p.account_ids) and owner_uid=p_owner and platform='instagram') then 2200 when exists(select 1 from public.social_accounts where id=any(p.account_ids) and owner_uid=p_owner and platform='linkedin') then 3000 else 4096 end) or (p_asset_id is null and length(trim(p_caption))=0) or (p_scheduled_at is not null and p_scheduled_at<=now()) then raise exception 'Invalid post'; end if;
  update public.social_posts set title=p_title,caption=p_caption,asset_id=p_asset_id,youtube_made_for_kids=p_youtube_made_for_kids,youtube_tags=p_youtube_tags,scheduled_at=p_scheduled_at,updated_at=now() where id=p_id and owner_uid=p_owner;
  update public.social_deliveries d set scheduled_at=coalesce(nullif((select sp.variants->(d.account_id::text)->>'scheduled_at' from public.social_posts sp where sp.id=p_id),'')::timestamptz,p_scheduled_at,now()) where post_id=p_id and owner_uid=p_owner;
end $$;
revoke all on function public.social_edit_queued(text,uuid,text,text,uuid,timestamptz,boolean,text[]) from public, anon, authenticated;
grant execute on function public.social_edit_queued(text,uuid,text,text,uuid,timestamptz,boolean,text[]) to service_role;

-- Cloudflare R2 video storage (per owner, encrypted settings; assets remember where they live)
create table if not exists public.social_r2_configs (
  id text primary key, owner_uid text not null unique, payload_enc text not null, updated_at timestamptz not null default now()
);
alter table public.social_r2_configs enable row level security;
revoke all on public.social_r2_configs from public, anon, authenticated;
grant all on public.social_r2_configs to service_role;
alter table public.social_assets add column if not exists storage_backend text check (storage_backend in ('r2'));
alter table public.social_assets add column if not exists storage_bucket text;
-- Large videos: cloud uploads are multipart until completed.
alter table public.social_assets add column if not exists upload_id text;

-- Per-account versions of a post (title, caption, YouTube tags, time), keyed by account ID.
alter table public.social_posts add column if not exists variants jsonb;
-- Custom video thumbnails (full image + small Telegram copy), stored like videos (R2/B2 or Supabase).
create table if not exists public.social_images (
  id uuid primary key, owner_uid text not null, name text not null, size int not null, content_type text not null,
  width int, height int, storage_path text not null, small_path text, storage_backend text check (storage_backend in ('r2')), storage_bucket text,
  created_at timestamptz not null default now()
);
alter table public.social_images enable row level security;
revoke all on public.social_images from public, anon, authenticated;
grant all on public.social_images to service_role;
alter table public.social_posts add column if not exists thumbnail_id uuid;
alter table public.social_assets add column if not exists transcript text;
alter table public.social_assets add column if not exists transcript_name text;

-- Videos up to 2 GB, and files removed by the user or by free-plan clean-up are kept as 'expired' records.
alter table public.social_assets drop constraint if exists social_assets_size_check;
alter table public.social_assets add constraint social_assets_size_check check (size > 0 and size <= 2147483648);
alter table public.social_assets drop constraint if exists social_assets_status_check;
alter table public.social_assets add constraint social_assets_status_check check (status in ('uploading','ready','expired'));
alter table public.social_images add column if not exists status text not null default 'ready' check (status in ('ready','expired'));
