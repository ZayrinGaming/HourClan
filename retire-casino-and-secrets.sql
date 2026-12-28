begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

revoke execute on function
  public.advance_clan_hunt(text),
  public.play_founders_puzzle(text,text,text,text[]),
  public.spin_sands_of_fortune(uuid,integer),
  public.play_clan_hour21(text,uuid,integer,uuid),
  public.open_clan_relic_chest(uuid,integer),
  public.open_clan_relic_bundle(uuid,integer[]),
  public.view_clan_trade_hall(),
  public.trade_clan_relic(text,uuid,text,integer)
from public, anon, authenticated;

-- A push refunds the original stake for any hand still open at retirement.
update public.clan_hour21_rounds set outcome = 'push' where outcome = 'playing';
notify pgrst, 'reload schema';
commit;
