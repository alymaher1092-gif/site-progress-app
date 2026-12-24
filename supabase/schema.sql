-- Site Progress app: database setup for Supabase.
-- Run once in Supabase: Dashboard > SQL Editor > New query > paste > Run.

-- 1. User profiles and roles ------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users on delete cascade,
  full_name   text,
  role        text not null default 'site' check (role in ('site', 'reviewer', 'admin')),
  created_at  timestamptz not null default now()
);

-- Create a profile automatically when a user is added.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users for each row execute function public.handle_new_user();

create or replace function public.is_reviewer()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('reviewer', 'admin'));
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

-- 2. Progress entries recorded on site ------------------------------------
create table if not exists public.progress_entries (
  id             uuid primary key,                      -- generated on the phone, makes sync safe to retry
  activity_id    text not null,                         -- P6 Activity ID
  element_id     text,                                  -- network element (manhole, pipe run...) or null for the whole activity
  user_id        uuid not null default auth.uid() references auth.users,
  actual_start   date,
  actual_finish  date,
  pct_complete   numeric(5,1) not null check (pct_complete between 0 and 100),
  note           text,
  photo_paths    text[] not null default '{}',
  lat            double precision,
  lng            double precision,
  gps_accuracy_m double precision,
  recorded_at    timestamptz not null,                  -- when it was entered on site
  synced_at      timestamptz not null default now(),
  review_status  text not null default 'pending' check (review_status in ('pending', 'approved', 'rejected')),
  reviewed_by    uuid references auth.users,
  reviewed_at    timestamptz,
  review_note    text,
  constraint finish_needs_start check (actual_finish is null or actual_start is not null),
  constraint finish_after_start check (actual_finish is null or actual_finish >= actual_start)
);

-- for databases created before element tracking:
alter table public.progress_entries add column if not exists element_id text;
create index if not exists progress_entries_activity_idx on public.progress_entries (activity_id, element_id, recorded_at desc);
create index if not exists progress_entries_review_idx on public.progress_entries (review_status, recorded_at desc);

alter table public.profiles enable row level security;
alter table public.progress_entries enable row level security;

-- Newer Supabase projects don't grant table access by default; RLS below still limits each row.
grant select, update on public.profiles to authenticated;
grant select, insert, update on public.progress_entries to authenticated;

drop policy if exists "profiles readable by team" on public.profiles;
create policy "profiles readable by team" on public.profiles for select to authenticated using (true);

drop policy if exists "admins manage profiles" on public.profiles;
create policy "admins manage profiles" on public.profiles for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "team reads progress" on public.progress_entries;
create policy "team reads progress" on public.progress_entries for select to authenticated using (true);

drop policy if exists "users add own progress" on public.progress_entries;
create policy "users add own progress" on public.progress_entries for insert to authenticated
  with check (user_id = auth.uid() and review_status = 'pending');

drop policy if exists "reviewers review progress" on public.progress_entries;
create policy "reviewers review progress" on public.progress_entries for update to authenticated
  using (public.is_reviewer()) with check (public.is_reviewer());

-- Latest non-rejected entry per activity (what the phones show as current progress).
drop view if exists public.latest_progress;
create view public.latest_progress with (security_invoker = true) as
  select distinct on (activity_id, coalesce(element_id, ''))
    e.activity_id, e.element_id, e.actual_start, e.actual_finish, e.pct_complete, e.recorded_at,
    e.review_status, p.full_name as recorded_by
  from public.progress_entries e
  left join public.profiles p on p.id = e.user_id
  where e.review_status <> 'rejected'
  order by activity_id, coalesce(element_id, ''), recorded_at desc;
grant select on public.latest_progress to authenticated;

-- 3. Photo storage ---------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('progress-photos', 'progress-photos', false)
on conflict (id) do nothing;

drop policy if exists "team views photos" on storage.objects;
create policy "team views photos" on storage.objects for select to authenticated
  using (bucket_id = 'progress-photos');

drop policy if exists "users upload own photos" on storage.objects;
create policy "users upload own photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'progress-photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- 4. Site map calibration (two points measured on site) -------------------
create table if not exists public.map_calibration (
  id          bigint generated always as identity primary key,
  points      jsonb not null,            -- [{grid:[x,y], gps:[lat,lng], acc}, {...}]
  created_by  uuid not null default auth.uid() references auth.users,
  created_at  timestamptz not null default now()
);
alter table public.map_calibration enable row level security;
grant select, insert on public.map_calibration to authenticated;

drop policy if exists "team reads calibration" on public.map_calibration;
create policy "team reads calibration" on public.map_calibration for select to authenticated using (true);

drop policy if exists "reviewers calibrate map" on public.map_calibration;
create policy "reviewers calibrate map" on public.map_calibration for insert to authenticated
  with check (public.is_reviewer() and created_by = auth.uid());

-- 5. Areas of concern raised on site --------------------------------------
create table if not exists public.concerns (
  id           uuid primary key,                       -- generated on the phone
  title        text not null check (length(title) between 1 and 200),
  details      text,
  general      boolean not null default false,         -- true = affects all buildings
  areas        text[] not null default '{}',           -- affected P6 areas
  buildings    text[] not null default '{}',           -- optional: affected buildings within those areas
  photo_paths  text[] not null default '{}',
  lat          double precision,
  lng          double precision,
  status       text not null default 'open' check (status in ('open', 'closed')),
  user_id      uuid not null default auth.uid() references auth.users,
  created_at   timestamptz not null,
  synced_at    timestamptz not null default now(),
  closed_by    uuid references auth.users,
  closed_at    timestamptz,
  close_note   text,
  owner_name   text check (owner_name is null or length(owner_name) <= 120), -- who must act (team member or outside party)
  owner_id     uuid references auth.users,             -- set when the owner is an app user
  due_date     date,
  constraint concern_has_scope check (general or cardinality(areas) > 0)
);
create index if not exists concerns_created_idx on public.concerns (created_at desc);
-- added 6-Dec (batch 8) for databases created before then:
alter table public.concerns add column if not exists owner_name text check (owner_name is null or length(owner_name) <= 120);
alter table public.concerns add column if not exists owner_id uuid references auth.users;
alter table public.concerns add column if not exists due_date date;
alter table public.concerns add column if not exists start_date date;  -- batch 12 (7-Dec-2026)
alter table public.concerns enable row level security;
grant select, insert, update on public.concerns to authenticated;

drop policy if exists "team reads concerns" on public.concerns;
create policy "team reads concerns" on public.concerns for select to authenticated using (true);

drop policy if exists "users add own concerns" on public.concerns;
create policy "users add own concerns" on public.concerns for insert to authenticated
  with check (user_id = auth.uid() and status = 'open');

drop policy if exists "owner or reviewer updates concerns" on public.concerns;
create policy "owner or reviewer updates concerns" on public.concerns for update to authenticated
  using (user_id = auth.uid() or owner_id = auth.uid() or public.is_reviewer())
  with check (user_id = auth.uid() or owner_id = auth.uid() or public.is_reviewer());

-- 8. Several projects (8-Dec-2026: Mourjan = 'mrj', Yanbu Substation = 'yanbu') ----------
-- Every row belongs to one project; the apps read and write only the open project's rows.
alter table public.progress_entries add column if not exists project text not null default 'mrj';
alter table public.concerns add column if not exists project text not null default 'mrj';
alter table public.map_calibration add column if not exists project text not null default 'mrj';
create index if not exists progress_entries_project_idx on public.progress_entries (project, recorded_at desc);
create index if not exists concerns_project_idx on public.concerns (project, created_at desc);
-- batch 14: optional remaining duration (working days) entered on site
alter table public.progress_entries add column if not exists remaining_days numeric(6,1) check (remaining_days is null or remaining_days between 0 and 2000);
create or replace view public.latest_progress with (security_invoker = true) as
  select distinct on (activity_id, coalesce(element_id, ''))
    e.activity_id, e.element_id, e.actual_start, e.actual_finish, e.pct_complete, e.recorded_at,
    e.review_status, p.full_name as recorded_by, e.project, e.remaining_days
  from public.progress_entries e
  left join public.profiles p on p.id = e.user_id
  where e.review_status <> 'rejected'
  order by activity_id, coalesce(element_id, ''), recorded_at desc;
grant select on public.latest_progress to authenticated;

-- 9. Per-user project access (9-Dec-2026) -------------------------------------
-- profiles.projects: the projects a user may open, e.g. '{yanbu}'. Null = every project (all existing users).
-- Rows of other projects are hidden from that user and cannot be written.
alter table public.profiles add column if not exists projects text[];

create or replace function public.can_see(p text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select projects is null or p = any(projects) from public.profiles where id = auth.uid()), true);
$$;

drop policy if exists "team reads progress" on public.progress_entries;
create policy "team reads progress" on public.progress_entries for select to authenticated using (public.can_see(project));
drop policy if exists "users add own progress" on public.progress_entries;
create policy "users add own progress" on public.progress_entries for insert to authenticated
  with check (user_id = auth.uid() and review_status = 'pending' and public.can_see(project));
drop policy if exists "reviewers review progress" on public.progress_entries;
create policy "reviewers review progress" on public.progress_entries for update to authenticated
  using (public.is_reviewer() and public.can_see(project)) with check (public.is_reviewer() and public.can_see(project));

drop policy if exists "team reads concerns" on public.concerns;
create policy "team reads concerns" on public.concerns for select to authenticated using (public.can_see(project));
drop policy if exists "users add own concerns" on public.concerns;
create policy "users add own concerns" on public.concerns for insert to authenticated
  with check (user_id = auth.uid() and status = 'open' and public.can_see(project));
drop policy if exists "owner or reviewer updates concerns" on public.concerns;
create policy "owner or reviewer updates concerns" on public.concerns for update to authenticated
  using ((user_id = auth.uid() or public.is_reviewer()) and public.can_see(project))
  with check ((user_id = auth.uid() or public.is_reviewer()) and public.can_see(project));

drop policy if exists "team reads calibration" on public.map_calibration;
create policy "team reads calibration" on public.map_calibration for select to authenticated using (public.can_see(project));
drop policy if exists "reviewers calibrate map" on public.map_calibration;
create policy "reviewers calibrate map" on public.map_calibration for insert to authenticated
  with check (public.is_reviewer() and created_by = auth.uid() and public.can_see(project));
-- Give a user Yanbu only:  update public.profiles set projects = '{yanbu}' where id = (select id from auth.users where email = '<email>');

-- 10. Voice notes (batch 18, 23-Dec-2026) ---------------------------------------
-- A recording on a building (kept 6 days; app/js/voicenote.js NOTE_DAYS) or on a concern (kept with the concern).
-- Files: voice-notes/<project>/<user id>/buildings|concerns/<id>.<ext>
create table if not exists public.voice_notes (
  id             uuid primary key,                      -- generated on the phone
  project        text not null,
  building_id    text not null,                         -- building on the site map (layout.json)
  building_name  text not null,
  area           text,
  path           text not null,
  mime           text,
  seconds        integer,
  user_id        uuid not null default auth.uid() references auth.users,
  recorded_at    timestamptz not null,
  synced_at      timestamptz not null default now()
);
create index if not exists voice_notes_project_idx on public.voice_notes (project, recorded_at desc);
alter table public.voice_notes enable row level security;
grant select, insert, delete on public.voice_notes to authenticated;

drop policy if exists "team reads voice notes" on public.voice_notes;
create policy "team reads voice notes" on public.voice_notes for select to authenticated using (public.can_see(project));
drop policy if exists "users add own voice notes" on public.voice_notes;
create policy "users add own voice notes" on public.voice_notes for insert to authenticated
  with check (user_id = auth.uid() and public.can_see(project)
    and path like project || '/' || auth.uid()::text || '/buildings/%');
-- The recorder can delete a note any time; after 6 days any team member's phone clears it at its next sync.
drop policy if exists "own or expired voice notes are deleted" on public.voice_notes;
create policy "own or expired voice notes are deleted" on public.voice_notes for delete to authenticated
  using (public.can_see(project) and (user_id = auth.uid() or recorded_at < now() - interval '6 days'));

alter table public.concerns add column if not exists voice_path text;
alter table public.concerns add column if not exists voice_mime text;
alter table public.concerns add column if not exists voice_seconds integer;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('voice-notes', 'voice-notes', false, 10485760, array['audio/*'])
on conflict (id) do nothing;

drop policy if exists "team hears voice notes" on storage.objects;
create policy "team hears voice notes" on storage.objects for select to authenticated
  using (bucket_id = 'voice-notes' and public.can_see((storage.foldername(name))[1]));
drop policy if exists "users upload own voice notes" on storage.objects;
create policy "users upload own voice notes" on storage.objects for insert to authenticated
  with check (bucket_id = 'voice-notes' and public.can_see((storage.foldername(name))[1])
    and (storage.foldername(name))[2] = auth.uid()::text);
-- Only building notes can be deleted, under the same rule as their row (the file goes first, then the row).
drop policy if exists "own or expired voice files are deleted" on storage.objects;
create policy "own or expired voice files are deleted" on storage.objects for delete to authenticated
  using (bucket_id = 'voice-notes' and (storage.foldername(name))[3] = 'buildings'
    and exists (select 1 from public.voice_notes v where v.path = storage.objects.name
      and (v.user_id = auth.uid() or v.recorded_at < now() - interval '6 days')));

-- 11. Labelled photos (23-Dec-2026) --------------------------------------------
-- A photo taken from the site map with "Activity - Structure - Area" written under it (app/js/photolabel.js, photolist.js).
-- Kept until its photographer deletes it. Files: labelled-photos/<project>/<user id>/<id>.jpg and <id>-s.jpg (small, for the list)
create table if not exists public.labelled_photos (
  id             uuid primary key,                      -- generated on the phone
  project        text not null,
  name           text not null,                         -- structure on the map
  area           text,
  activity       text,
  path           text not null,
  user_id        uuid not null default auth.uid() references auth.users,
  taken_at       timestamptz not null,
  synced_at      timestamptz not null default now()
);
create index if not exists labelled_photos_project_idx on public.labelled_photos (project, taken_at desc);
alter table public.labelled_photos enable row level security;
grant select, insert, delete on public.labelled_photos to authenticated;

drop policy if exists "team sees labelled photos" on public.labelled_photos;
create policy "team sees labelled photos" on public.labelled_photos for select to authenticated using (public.can_see(project));
drop policy if exists "users add own labelled photos" on public.labelled_photos;
create policy "users add own labelled photos" on public.labelled_photos for insert to authenticated
  with check (user_id = auth.uid() and public.can_see(project) and path = project || '/' || auth.uid()::text || '/' || id::text || '.jpg');
drop policy if exists "users delete own labelled photos" on public.labelled_photos;
create policy "users delete own labelled photos" on public.labelled_photos for delete to authenticated
  using (user_id = auth.uid() and public.can_see(project));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('labelled-photos', 'labelled-photos', false, 5242880, array['image/jpeg'])
on conflict (id) do nothing;

drop policy if exists "team sees labelled photo files" on storage.objects;
create policy "team sees labelled photo files" on storage.objects for select to authenticated
  using (bucket_id = 'labelled-photos' and public.can_see((storage.foldername(name))[1]));
drop policy if exists "users upload own labelled photo files" on storage.objects;
create policy "users upload own labelled photo files" on storage.objects for insert to authenticated
  with check (bucket_id = 'labelled-photos' and public.can_see((storage.foldername(name))[1])
    and (storage.foldername(name))[2] = auth.uid()::text);
drop policy if exists "users delete own labelled photo files" on storage.objects;
create policy "users delete own labelled photo files" on storage.objects for delete to authenticated
  using (bucket_id = 'labelled-photos' and (storage.foldername(name))[2] = auth.uid()::text);

-- 12. Data date per project (24-Dec-2026) ---------------------------------------
-- The day planned and actual are read up to in the app (app/js/datadate.js). Null or no row = today.
-- The whole team reads it; reviewers and admins change it, for the projects they may open.
create table if not exists public.project_settings (
  project     text primary key,
  data_date   date,
  updated_by  uuid default auth.uid() references auth.users,
  updated_at  timestamptz not null default now()
);
alter table public.project_settings enable row level security;
grant select, insert, update on public.project_settings to authenticated;

drop policy if exists "team reads project settings" on public.project_settings;
create policy "team reads project settings" on public.project_settings for select to authenticated using (public.can_see(project));
drop policy if exists "reviewers add project settings" on public.project_settings;
create policy "reviewers add project settings" on public.project_settings for insert to authenticated
  with check (public.is_reviewer() and public.can_see(project) and updated_by = auth.uid());
drop policy if exists "reviewers change project settings" on public.project_settings;
create policy "reviewers change project settings" on public.project_settings for update to authenticated
  using (public.is_reviewer() and public.can_see(project))
  with check (public.is_reviewer() and public.can_see(project) and updated_by = auth.uid());

-- 13. Weekly round and undo (24-Dec-2026) ----------------------------------------
-- "No change this week" on a structure (app/js/round.js). Structures with an update need no row here.
create table if not exists public.site_visits (
  id          uuid primary key,                      -- generated on the phone
  project     text not null,
  structure   text not null,                         -- key of the structure: b:<building>, p:<building>:<part>, e:<element>, g:<area|building>
  name        text not null,
  area        text,
  user_id     uuid not null default auth.uid() references auth.users,
  visited_at  timestamptz not null,
  synced_at   timestamptz not null default now()
);
create index if not exists site_visits_project_idx on public.site_visits (project, visited_at desc);
alter table public.site_visits enable row level security;
grant select, insert, delete on public.site_visits to authenticated;

drop policy if exists "team reads site visits" on public.site_visits;
create policy "team reads site visits" on public.site_visits for select to authenticated using (public.can_see(project));
drop policy if exists "users add own site visits" on public.site_visits;
create policy "users add own site visits" on public.site_visits for insert to authenticated
  with check (user_id = auth.uid() and public.can_see(project));
drop policy if exists "users undo own site visits" on public.site_visits;
create policy "users undo own site visits" on public.site_visits for delete to authenticated
  using (user_id = auth.uid() and public.can_see(project) and synced_at > now() - interval '24 hours');

-- Undo last save: a user takes back their own update within 24 hours, as long as the office has not reviewed it.
grant delete on public.progress_entries to authenticated;
drop policy if exists "users undo own new progress" on public.progress_entries;
create policy "users undo own new progress" on public.progress_entries for delete to authenticated
  using (user_id = auth.uid() and review_status = 'pending' and public.can_see(project) and synced_at > now() - interval '24 hours');

-- 14. Tracking sheet template (24-Dec-2026) ----------------------------------------
-- The team's own tracking workbook, filled by the app on download (app/js/trackexport.js). It holds rates and amounts, so it
-- is kept in a private bucket: only reviewers and admins of the project can read, upload or replace it.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tracking-sheets', 'tracking-sheets', false, 41943040, array['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
on conflict (id) do nothing;

drop policy if exists "reviewers read tracking sheets" on storage.objects;
create policy "reviewers read tracking sheets" on storage.objects for select to authenticated
  using (bucket_id = 'tracking-sheets' and public.is_reviewer() and public.can_see((storage.foldername(name))[1]));
drop policy if exists "reviewers upload tracking sheets" on storage.objects;
create policy "reviewers upload tracking sheets" on storage.objects for insert to authenticated
  with check (bucket_id = 'tracking-sheets' and public.is_reviewer() and public.can_see((storage.foldername(name))[1]));
drop policy if exists "reviewers remove tracking sheets" on storage.objects;
create policy "reviewers remove tracking sheets" on storage.objects for delete to authenticated
  using (bucket_id = 'tracking-sheets' and public.is_reviewer() and public.can_see((storage.foldername(name))[1]));
