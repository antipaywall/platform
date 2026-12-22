-- Keep the visitor history and report fields from 0013. A shared idea can be
-- someone's only page. The submission form at /ideas/new is a separate route.
-- As with /signin, a recorded action always takes precedence over this guess.
create or replace function public.visitor_days(p_from date, p_to date)
returns table (
  day date, visitor text, first_at timestamptz, last_at timestamptz, views int, landing text,
  country text, device text, referrer_host text, utm_source text, utm_medium text, utm_campaign text,
  utm_content text, source text, pages jsonb, events jsonb, signups int, automated text
)
language sql stable security invoker set search_path = ''
as $$
  with d as (
    select v.day, v.visitor,
           min(v.created_at) as first_at, max(v.created_at) as last_at, count(*)::int as views,
           (array_agg(v.path order by v.created_at, v.id))[1] as landing,
           (array_agg(v.country order by v.created_at, v.id))[1] as country,
           (array_agg(v.device order by v.created_at, v.id))[1] as device,
           (array_agg(v.referrer_host order by v.created_at, v.id))[1] as referrer_host,
           (array_agg(v.utm_source order by v.created_at, v.id))[1] as utm_source,
           (array_agg(v.utm_medium order by v.created_at, v.id))[1] as utm_medium,
           (array_agg(v.utm_campaign order by v.created_at, v.id))[1] as utm_campaign,
           (array_agg(v.utm_content order by v.created_at, v.id))[1] as utm_content,
           jsonb_agg(jsonb_build_object('at', v.created_at, 'path', v.path) order by v.created_at, v.id) as pages
      from public.page_views v
     where v.day between p_from and p_to
     group by v.day, v.visitor
  ), e as (
    select ev.day, ev.visitor,
           jsonb_agg(jsonb_build_object('at', ev.created_at, 'kind', ev.kind, 'subject', ev.subject, 'person', ev.person_id) order by ev.created_at, ev.id) as events,
           (count(*) filter (where ev.kind = any (public.signup_kinds())))::int as signups
      from public.events ev
     where ev.visitor is not null and ev.day between p_from and p_to
     group by ev.day, ev.visitor
  ), j as (
    select d.*, coalesce(e.events, '[]'::jsonb) as events, coalesce(e.signups, 0) as signups,
           (e.visitor is not null) as acted,
           (d.views = 1 and e.visitor is null and d.referrer_host is null and d.utm_source is null) as bare
      from d left join e on e.day = d.day and e.visitor = d.visitor
  )
  select j.day, j.visitor, j.first_at, j.last_at, j.views, j.landing, j.country, j.device,
         j.referrer_host, j.utm_source, j.utm_medium, j.utm_campaign, j.utm_content,
         public.source_key(j.utm_source, j.referrer_host), j.pages, j.events, j.signups,
         case
           when j.acted then null
           when j.views >= 3 and j.last_at - j.first_at < (j.views - 1) * interval '1 second' then 'fast'
           when j.bare and j.landing <> '/'
                and (j.landing not like '/ideas/%' or j.landing = '/ideas/new') then 'inner'
           when j.bare and j.landing = '/'
                and count(*) filter (where j.bare and j.landing = '/')
                      over (partition by j.country, date_trunc('minute', j.first_at)) >= 5 then 'burst'
         end
    from j;
$$;

revoke execute on function public.visitor_days(date, date) from public, anon, authenticated;
grant execute on function public.visitor_days(date, date) to service_role;
