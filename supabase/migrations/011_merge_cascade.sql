-- ============================================================
-- Family Tree — Merge several pairs at once (a cascading merge), and undo it
-- 011_merge_cascade.sql
--
-- Merging two entries of one person can leave others duplicated: when both
-- copies of a mother had their own copy of the same children, the kept
-- mother would end up with every child twice. The merge screen therefore
-- works out the whole cascade (lib/merge/cascade.ts): the chosen pair, then
-- same-named children and spouses, and so on downwards. It sends the list
-- here, in order.
--
-- • merge_people_many({pairs: [{keep, drop, name?}, …]}) runs the existing
--   merge_people() (010) for each pair, in order, in ONE transaction. Each
--   pair's conflicts are re-checked there against the tree as the pairs
--   before it left it. Any refusal rolls back everything, and the message
--   names the pair that failed. Answer: {snapshots: [...]}, one per pair.
-- • undo_merge_many({snapshots: [...]}) runs undo_merge() (010) for each
--   snapshot in REVERSE order, in one transaction: all of it, or none of it
--   if any one can no longer be undone.
--
-- 010's functions are unchanged. Both run with the caller's rights
-- (SECURITY INVOKER) and refuse anyone but the owner. EXECUTE is granted to
-- signed-in users only; new functions get no grants by default (2026-05-30
-- Data API change, see 004, 007, 009 and 010).
-- ============================================================

create or replace function public.merge_people_many(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  pair       jsonb;
  k_name     text;
  d_name     text;
  result     jsonb;
  snapshots  jsonb := '[]'::jsonb;
  n          int := 0;
begin
  if not is_owner() then
    raise exception 'فقط مالك الموقع يمكنه دمج الأشخاص' using errcode = '42501';
  end if;
  if jsonb_typeof(p->'pairs') is distinct from 'array' or jsonb_array_length(p->'pairs') = 0 then
    raise exception 'لا أزواج للدمج.' using errcode = '22023';
  end if;
  if jsonb_array_length(p->'pairs') > 500 then
    raise exception 'عدد كبير جداً من الأشخاص للدمج دفعة واحدة.' using errcode = '22023';
  end if;

  for pair in select * from jsonb_array_elements(p->'pairs') loop
    n := n + 1;
    select name into k_name from people where id = nullif(pair->>'keep', '')::uuid;
    select name into d_name from people where id = nullif(pair->>'drop', '')::uuid;
    begin
      result := merge_people(pair);
    exception when others then
      -- Re-raised: the whole call (every pair before this one too) rolls back.
      raise exception '%', 'لم يتم أي دمج. تعذّر دمج «' || coalesce(d_name, '؟') || '» مع «' || coalesce(k_name, '؟')
        || '» (' || n || ' من ' || jsonb_array_length(p->'pairs') || '): ' || sqlerrm
        using errcode = sqlstate;
    end;
    snapshots := snapshots || jsonb_build_array(result->'snapshot');
  end loop;

  return jsonb_build_object('snapshots', snapshots);
end;
$$;

create or replace function public.undo_merge_many(s jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  i        int;
  total    int;
  restored jsonb := '[]'::jsonb;
begin
  if not is_owner() then
    raise exception 'فقط مالك الموقع يمكنه التراجع عن الدمج' using errcode = '42501';
  end if;
  if jsonb_typeof(s->'snapshots') is distinct from 'array' then
    raise exception 'لا شيء للتراجع عنه.' using errcode = '22023';
  end if;
  total := jsonb_array_length(s->'snapshots');

  -- Last merge first: each undo finds the tree exactly as its merge left it.
  for i in reverse total - 1 .. 0 loop
    begin
      restored := restored || jsonb_build_array(undo_merge(s->'snapshots'->i)->'restored');
    exception when others then
      raise exception '%', 'لم يتم التراجع عن أي شيء: ' || sqlerrm using errcode = sqlstate;
    end;
  end loop;

  return jsonb_build_object('restored', restored);
end;
$$;

revoke all on function public.merge_people_many(jsonb) from public, anon;
grant execute on function public.merge_people_many(jsonb) to authenticated;
revoke all on function public.undo_merge_many(jsonb) from public, anon;
grant execute on function public.undo_merge_many(jsonb) to authenticated;
