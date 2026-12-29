begin;
revoke execute on function public.clan_daily_check_in(boolean) from public, anon, authenticated;
notify pgrst, 'reload schema';
commit;
