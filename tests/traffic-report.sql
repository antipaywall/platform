-- Run with psql -X -v ON_ERROR_STOP=1 -f tests/traffic-report.sql on a migrated local database.
begin read only;

do $$
declare
  example record;
begin
  if not (select proisstrict from pg_proc where oid = 'public.source_alias(text)'::regprocedure) then
    raise exception 'A missing source would still run the alias lookup';
  end if;

  for example in
    select * from (values
      (null, null, 'direct'),
      ('', '', 'direct'),
      (null, 'google.co.uk', 'search'),
      ('', 't.co', 'x'),
      ('HN', null, 'hackernews'),
      ('newsletter', 'google.com', 'email'),
      ('My-Post', 't.co', 'my-post'),
      (null, 'example.org', 'example.org')
    ) as cases(tag, host, expected)
  loop
    if public.source_key(example.tag, example.host) is distinct from example.expected then
      raise exception 'Unexpected attribution for tag %, host %, expected %',
        example.tag, example.host, example.expected;
    end if;
  end loop;
end $$;

rollback;
