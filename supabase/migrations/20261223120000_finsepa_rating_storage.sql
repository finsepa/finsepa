-- Private bucket for Finsepa Rating data (server-only; read/written with the service role).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('finsepa-rating', 'finsepa-rating', false, 20971520, array['application/gzip']::text[])
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- Restrictive: ANDed with every permissive policy (including broad ones such as a project-wide
-- public read), so anon / signed-in clients can never read, list or write this bucket.
-- The service role bypasses RLS.
drop policy if exists "No client access to finsepa-rating" on storage.objects;
create policy "No client access to finsepa-rating"
on storage.objects
as restrictive
for all
to anon, authenticated
using (bucket_id <> 'finsepa-rating')
with check (bucket_id <> 'finsepa-rating');
