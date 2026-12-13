alter table public.images enable row level security;

drop policy if exists "Authenticated users can upload their own images"
on public.images;

create policy "Authenticated users can upload their own images"
on public.images
for insert
to authenticated
with check (
  profile_id = auth.uid()
  and (
    is_common_use is false
    or (
      is_common_use is true
      and is_superadmin(auth.uid())
    )
  )
);
