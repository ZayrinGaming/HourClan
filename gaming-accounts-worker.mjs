const endpoint = 'https://steamcommunity.com/openid/login';
const namespace = 'http://specs.openid.net/auth/2.0';
const origin = 'https://hourclan.com';
const lifetime = 600000;
const signedFields = ['op_endpoint','return_to','response_nonce','assoc_handle','claimed_id','identity'];

function json(data,status=200) {
  return Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
}

function returnTo(state) {
  return origin+'/Account?steam_state='+state;
}

export class GamingAccounts {
  constructor(context) {
    this.storage = context.storage;
  }

  async fetch(request) {
    const route = request.method+' '+new URL(request.url).pathname;
    switch (route) {
      case 'GET /': {
        const values = await this.storage.get(['steam','activision']);
        return json({steam:values.get('steam') ?? null,activision:values.get('activision') ?? null});
      }
      case 'POST /steam/start': {
        const state = crypto.randomUUID();
        await this.storage.put('steamState',{state,expires:Date.now()+lifetime});
        const login = new URL(endpoint);
        login.search = new URLSearchParams({
          'openid.ns':namespace,'openid.mode':'checkid_setup',
          'openid.claimed_id':namespace+'/identifier_select',
          'openid.identity':namespace+'/identifier_select',
          'openid.realm':origin+'/','openid.return_to':returnTo(state)
        });
        return json({url:login.href});
      }
      case 'POST /steam/complete':
        return this.completeSteam(await request.text());
      case 'DELETE /steam':
        await this.storage.delete(['steam','steamState']);
        return json({});
      case 'PUT /activision': {
        const id = (await request.text()).trim();
        if (!id) await this.storage.delete('activision');
        else {
          if (!/^[\p{L}\p{M}\p{N}_ .-]{2,24}(?:#[0-9]{1,12})?$/u.test(id)) {
            return json({error:'Enter your in-game Activision ID, including the # and digits if shown.'},400);
          }
          await this.storage.put('activision',id);
        }
        return json({activision:id || null});
      }
      default:
        return json({error:'This action is unavailable.'},405);
    }
  }

  async completeSteam(query) {
    const params = new URLSearchParams(query);
    const state = params.get('steam_state');
    const pending = await this.storage.get('steamState');
    if (!pending || state!==pending.state || pending.expires<=Date.now()) {
      return json({error:'This Steam linking request expired. Start again from Account.'},400);
    }
    if (new Set(params.keys()).size!==params.size) return json({error:'Invalid Steam response.'},400);
    if (params.get('openid.mode')==='cancel') return json({error:'Steam linking was canceled.'},400);

    const claimed = params.get('openid.claimed_id');
    const steamId = claimed?.match(/^https?:\/\/steamcommunity\.com\/openid\/id\/([0-9]{17})$/)?.[1];
    const nonce = params.get('openid.response_nonce');
    const timestamp = Date.parse(nonce?.slice(0,20));
    const signed = new Set(params.get('openid.signed')?.split(','));
    if (!steamId || params.get('openid.identity')!==claimed ||
        params.get('openid.mode')!=='id_res' || params.get('openid.ns')!==namespace ||
        ![endpoint,endpoint+'/'].includes(params.get('openid.op_endpoint')) ||
        params.get('openid.return_to')!==returnTo(state) || !nonce || nonce.length<=20 ||
        !Number.isFinite(timestamp) || Math.abs(Date.now()-timestamp)>lifetime ||
        !params.get('openid.sig') || !signedFields.every(field=>signed.has(field) && params.get('openid.'+field))) {
      return json({error:'Invalid Steam response. Start again from Account.'},400);
    }

    const assertion = new URLSearchParams([...params].filter(([key])=>key.startsWith('openid.')));
    assertion.set('openid.mode','check_authentication');
    const steam = await fetch(endpoint,{
      method:'POST',body:assertion,redirect:'error',signal:AbortSignal.timeout(8000)
    });
    if (!steam.ok || !(await steam.text()).split(/\r?\n/).includes('is_valid:true')) {
      return json({error:'Steam could not verify the link. Start again from Account.'},400);
    }

    const linked = await this.storage.transaction(async transaction=>{
      const current = await transaction.get('steamState');
      if (current?.state!==state || current.expires<=Date.now()) return false;
      await transaction.put('steam',steamId);
      await transaction.delete('steamState');
      return true;
    });
    return linked ? json({steam:steamId}) : json({error:'This Steam linking request is no longer active.'},409);
  }
}
