-- source_alias already returns null for a missing tag or referrer. Let Postgres
-- skip its lookup entirely. A direct visit would otherwise run it twice.
-- source_key must still run when either input is missing.
alter function public.source_alias(text) returns null on null input;
