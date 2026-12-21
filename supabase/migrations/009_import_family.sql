-- ============================================================
-- Family Tree — Import people from a file, and undo an import
-- 009_import_family.sql
--
-- «استيراد من ملف» (owner only, see IMPORT.md) works out in the browser
-- who in the file is already in the tree, then writes everything new in
-- ONE call to import_family(): all of it, or — on any error — none of it.
--
-- • Rows carry ids made in the browser, and every insert is
--   "on conflict do nothing", so retrying after a lost answer writes
--   nothing twice. Marriages are also checked in both orders (a,b)/(b,a).
-- • People already in the tree are never changed: `updates` only fill an
--   EMPTY mother_id or gender.
-- • The answer lists exactly what this call created; undo_import() takes
--   that list back and deletes just those rows — unless someone has been
--   linked to them since, which it refuses rather than break.
--
-- Both run with the caller's rights (SECURITY INVOKER), so RLS still
-- applies, and refuse anyone but the owner. EXECUTE is granted to
-- signed-in users only; new functions get no grants by default (2026-05-30
-- Data API change, see 004 and 007).
-- ============================================================

create or replace function public.import_family(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  new_people   uuid[];
  new_links    uuid[];
  new_marriages uuid[];
  filled       jsonb;
begin
  if not is_owner() then
    raise exception 'فقط مالك الموقع يمكنه الاستيراد' using errcode = '42501';
  end if;

  -- People (mother_id set just after, once every new person exists).
  with rows as (
    select (x->>'id')::uuid as id, btrim(x->>'name') as name,
           nullif(x->>'gender', '') as gender, (x->>'root_id')::uuid as root_id
    from jsonb_array_elements(coalesce(p->'people', '[]'::jsonb)) x
  ), ins as (
    insert into people (id, name, gender, root_id)
    select id, name, gender, root_id from rows
    on conflict do nothing
    returning id
  )
  select coalesce(array_agg(id), '{}') into new_people from ins;

  update people pe set mother_id = (x->>'mother_id')::uuid
  from jsonb_array_elements(coalesce(p->'people', '[]'::jsonb)) x
  where pe.id = (x->>'id')::uuid and pe.id = any(new_people)
    and nullif(x->>'mother_id', '') is not null;

  -- Parent links.
  with ins as (
    insert into parent_child (id, parent_id, child_id)
    select (x->>'id')::uuid, (x->>'parent_id')::uuid, (x->>'child_id')::uuid
    from jsonb_array_elements(coalesce(p->'parent_child', '[]'::jsonb)) x
    on conflict do nothing
    returning id
  )
  select coalesce(array_agg(id), '{}') into new_links from ins;

  -- Marriages, unless the pair already exists in either order.
  with rows as (
    select (x->>'id')::uuid as id, (x->>'person_a_id')::uuid as a, (x->>'person_b_id')::uuid as b
    from jsonb_array_elements(coalesce(p->'partnerships', '[]'::jsonb)) x
  ), ins as (
    insert into partnerships (id, person_a_id, person_b_id)
    select id, a, b from rows r
    where not exists (
      select 1 from partnerships q
      where (q.person_a_id = r.a and q.person_b_id = r.b) or (q.person_a_id = r.b and q.person_b_id = r.a))
    on conflict do nothing
    returning id
  )
  select coalesce(array_agg(id), '{}') into new_marriages from ins;

  -- Fill only EMPTY fields of people already in the tree, noting which
  -- fields really were empty (read before the update) for undo_import().
  with rows as (
    select (x->>'id')::uuid as id, nullif(x->>'mother_id', '')::uuid as new_m, nullif(x->>'gender', '') as new_g
    from jsonb_array_elements(coalesce(p->'updates', '[]'::jsonb)) x
  ), prior as (
    select pe.id, pe.mother_id as old_m, pe.gender as old_g, r.new_m, r.new_g
    from people pe join rows r on r.id = pe.id
    where (pe.mother_id is null and r.new_m is not null) or (pe.gender is null and r.new_g is not null)
  ), upd as (
    update people pe
    set mother_id = coalesce(pe.mother_id, b.new_m),
        gender    = coalesce(pe.gender, b.new_g)
    from prior b
    where pe.id = b.id
    returning b.id, b.old_m, b.old_g, b.new_m, b.new_g
  )
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'id', id,
           'mother_id', case when old_m is null then new_m end,
           'gender', case when old_g is null then new_g end))), '[]'::jsonb)
  into filled from upd;

  return jsonb_build_object(
    'people', coalesce(array_length(new_people, 1), 0),
    'parent_child', coalesce(array_length(new_links, 1), 0),
    'partnerships', coalesce(array_length(new_marriages, 1), 0),
    'updates', jsonb_array_length(filled),
    'created', jsonb_build_object(
      'people', to_jsonb(new_people),
      'parent_child', to_jsonb(new_links),
      'partnerships', to_jsonb(new_marriages),
      'updates', filled)
  );
end;
$$;

-- Takes back exactly what one import created: `p` is that import's
-- `created` object. Refuses if anyone has been linked to those people since.
create or replace function public.undo_import(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  ppl   uuid[] := array(select jsonb_array_elements_text(coalesce(p->'people', '[]'::jsonb))::uuid);
  links uuid[] := array(select jsonb_array_elements_text(coalesce(p->'parent_child', '[]'::jsonb))::uuid);
  pairs uuid[] := array(select jsonb_array_elements_text(coalesce(p->'partnerships', '[]'::jsonb))::uuid);
  n_people int; n_links int; n_pairs int;
begin
  if not is_owner() then
    raise exception 'فقط مالك الموقع يمكنه التراجع عن الاستيراد' using errcode = '42501';
  end if;

  if exists (select 1 from parent_child where (parent_id = any(ppl) or child_id = any(ppl)) and not (id = any(links)))
     or exists (select 1 from partnerships where (person_a_id = any(ppl) or person_b_id = any(ppl)) and not (id = any(pairs)))
     or exists (select 1 from people where original_person_id = any(ppl))
     or exists (select 1 from people where mother_id = any(ppl) and not (id = any(ppl))
                and not (id in (select (u->>'id')::uuid from jsonb_array_elements(coalesce(p->'updates', '[]'::jsonb)) u
                                where (u->>'mother_id')::uuid = people.mother_id)))
     or exists (select 1 from saved_views where top_person_id = any(ppl) or partner_id = any(ppl)) then
    raise exception 'لا يمكن التراجع: أُضيفت روابط أو أشخاص لهؤلاء بعد الاستيراد. احذفها أولاً أو عدّل يدوياً.'
      using errcode = '23503';
  end if;

  -- Undo the filled fields that still hold what the import put there.
  update people pe set mother_id = null
  from jsonb_array_elements(coalesce(p->'updates', '[]'::jsonb)) u
  where pe.id = (u->>'id')::uuid and u ? 'mother_id' and pe.mother_id = (u->>'mother_id')::uuid;
  update people pe set gender = null
  from jsonb_array_elements(coalesce(p->'updates', '[]'::jsonb)) u
  where pe.id = (u->>'id')::uuid and u ? 'gender' and pe.gender = u->>'gender';

  delete from partnerships where id = any(pairs);
  get diagnostics n_pairs = row_count;
  delete from parent_child where id = any(links);
  get diagnostics n_links = row_count;
  delete from people where id = any(ppl);
  get diagnostics n_people = row_count;

  return jsonb_build_object('people', n_people, 'parent_child', n_links, 'partnerships', n_pairs);
end;
$$;

revoke all on function public.import_family(jsonb) from public, anon;
grant execute on function public.import_family(jsonb) to authenticated;
revoke all on function public.undo_import(jsonb) from public, anon;
grant execute on function public.undo_import(jsonb) to authenticated;
