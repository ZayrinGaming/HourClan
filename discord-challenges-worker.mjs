const discord = 'https://discord.com/api/v10';
const site = 'https://hourclan.com';
const callback = site+'/api/discord/callback';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const discordId = /^[0-9]{17,25}$/;
const stateCookie = '__Host-hour-discord';
const cookieOptions = 'Path=/; Secure; HttpOnly; SameSite=Lax';
const json = (data,status=200,headers={}) => Response.json(data,{status,headers:{'Cache-Control':'no-store',...headers}});
const discordJson = {'Content-Type':'application/json'};

async function requestJson(url,options) {
  const response = await fetch(url,{...options,signal:AbortSignal.timeout(7500)});
  if (!response.ok) throw Error('Request rejected');
  return await response.json().catch(()=>null);
}

function database(project,apikey,name,args,authorization) {
  const headers = {...discordJson,apikey};
  if (authorization) headers.Authorization = authorization;
  else if (!apikey.startsWith('sb_secret_')) headers.Authorization = 'Bearer '+apikey;
  return requestJson(project+'/rest/v1/rpc/'+name,{method:'POST',headers,body:JSON.stringify(args)});
}

function linkedRedirect(result) {
  return new Response(null,{status:303,headers:{Location:site+'/Account.html?discord='+result,
    'Set-Cookie':`${stateCookie}=; ${cookieOptions}; Max-Age=0`,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
}

function bytes(hex) {
  return Uint8Array.from(hex.match(/../g),pair=>Number.parseInt(pair,16));
}

async function interaction(request,env,ctx,call,readUpload) {
  if (!/^[a-f0-9]{64}$/i.test(env.DISCORD_PUBLIC_KEY ?? '')) return json({},503);
  const signature = request.headers.get('X-Signature-Ed25519') ?? '';
  const timestamp = request.headers.get('X-Signature-Timestamp') ?? '';
  if (!/^[a-f0-9]{128}$/i.test(signature) || !/^\d{10}$/.test(timestamp) ||
    Math.abs(Date.now()/1000-Number(timestamp))>300 || !request.body) return json({},401);
  const body = await readUpload(request,64000);
  if (!body) return json({},413);
  const prefix = new TextEncoder().encode(timestamp);
  const signed = new Uint8Array(prefix.length+body.length);
  signed.set(prefix);
  signed.set(body,prefix.length);
  const publicKey = await crypto.subtle.importKey('raw',bytes(env.DISCORD_PUBLIC_KEY),'Ed25519',false,['verify']);
  if (!await crypto.subtle.verify('Ed25519',publicKey,bytes(signature),signed)) return json({},401);
  const payload = JSON.parse(new TextDecoder().decode(body));
  if (payload.type===1) return json({type:1});
  if (payload.type!==3 || payload.application_id!==env.DISCORD_CLIENT_ID) return json({},400);
  const [,decision,challenge] = /^(?:hour):(accept|decline):([\da-f-]+)$/i.exec(payload.data?.custom_id ?? '') ?? [];
  const actor = payload.member?.user?.id;
  if (!uuid.test(challenge ?? '') || ![actor,payload.guild_id,payload.channel_id].every(id=>discordId.test(id ?? ''))) {
    return json({type:4,data:{content:'This challenge action is unavailable.',flags:64}});
  }
  ctx.waitUntil((async()=>{
    const messages = {
      accepted:'Everyone has accepted. Open the challenge to propose or confirm a time.',
      waiting:'Your acceptance is saved. Scheduling opens when everyone accepts.',
      declined:'Challenge declined and updated on HourClan.com.',
      'link-account':'Link this Discord account in your HourClan.com profile first, then try again.',
      inactive:'This challenge has already ended.',
      unavailable:'This button is only available to players invited to this challenge.'
    };
    let result;
    try { result = await call('respond_to_discord_challenge',{challenge,account_id:actor,decision,
      guild_id:payload.guild_id,channel_id:payload.channel_id}); } catch { result = null; }
    const link = result==='link-account' ? site+'/Account.html' : site+'/Challenger.html?challenge='+challenge;
    await requestJson(discord+'/webhooks/'+payload.application_id+'/'+encodeURIComponent(payload.token)+'/messages/@original',{
      method:'PATCH',headers:discordJson,body:JSON.stringify({content:(messages[result] ?? 'Could not update the challenge. Try again.')+'\n'+link})
    }).catch(()=>{});
  })());
  return json({type:5,data:{flags:64}});
}

export async function discordChallengeRequest(request,env,ctx,project,key,readUpload) {
  const url = new URL(request.url);
  const secret = env.DISCORD_SUPABASE_SECRET;
  const call = (name,args) => database(project,secret,name,args);
  try {
    if (url.pathname==='/api/discord/interactions' && request.method==='POST') return await interaction(request,env,ctx,call,readUpload);
    if (!secret || !env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET) return json({error:'Discord linking is awaiting setup.'},503);
    if (url.pathname==='/api/discord/start' && request.method==='POST') {
      const authorization = request.headers.get('Authorization');
      if (!authorization?.startsWith('Bearer ') || authorization.length>6000) return json({},401);
      const state = crypto.randomUUID();
      await database(project,key,'begin_clan_discord_link',{link_state:state},authorization);
      const query = new URLSearchParams({client_id:env.DISCORD_CLIENT_ID,response_type:'code',scope:'identify',redirect_uri:callback,state});
      return json({url:'https://discord.com/oauth2/authorize?'+query},200,{'Set-Cookie':`${stateCookie}=${state}; ${cookieOptions}; Max-Age=600`});
    }
    if (url.pathname==='/api/discord/callback' && request.method==='GET') {
      const state = url.searchParams.get('state');
      const cookie = (request.headers.get('Cookie') ?? '').split(';').map(part=>part.trim()).find(part=>part.startsWith(stateCookie+'='));
      const code = url.searchParams.get('code');
      if (!uuid.test(state ?? '') || cookie!==`${stateCookie}=${state}` || !code || code.length>250) return linkedRedirect('cancelled');
      const token = await requestJson(discord+'/oauth2/token',{method:'POST',body:new URLSearchParams({grant_type:'authorization_code',
        code,redirect_uri:callback,client_id:env.DISCORD_CLIENT_ID,client_secret:env.DISCORD_CLIENT_SECRET})});
      const user = await requestJson(discord+'/users/@me',{headers:{Authorization:'Bearer '+token.access_token}});
      if (!discordId.test(user?.id ?? '') || !user.username) return linkedRedirect('failed');
      const result = await call('finish_clan_discord_link',{link_state:state,account_id:user.id,account_name:user.username});
      return linkedRedirect(['linked','already-linked','expired'].includes(result) ? result : 'failed');
    }
    return json({},404);
  } catch {
    return url.pathname==='/api/discord/callback' ? linkedRedirect('failed') : json({error:'Discord request failed. Try again.'},502);
  }
}

function challengePlayer({discord_id,name}) {
  if (discordId.test(discord_id ?? '')) return '<@'+discord_id+'>';
  return name.replace(/\s+/g,' ').replace(/([\\`*_~|\[\]<>])/g,'\\$1').replace(/@/g,'@\u200b');
}

export async function sendDiscordChallenges(env,project) {
  if (!env.DISCORD_BOT_TOKEN || !env.DISCORD_SUPABASE_SECRET) return;
  const call = (name,args) => database(project,env.DISCORD_SUPABASE_SECRET,name,args);
  const notifications = await call('claim_discord_challenge_announcements',{});
  await Promise.allSettled(notifications.map(async ({challenge,format,channel,team_one,team_two,mentions})=>{
    if (!uuid.test(challenge) || !discordId.test(channel)) return;
    const users = mentions.filter(id=>discordId.test(id));
    const challengers = team_one.map(challengePlayer).join(' and ');
    const opponents = team_two.map(challengePlayer).join(' and ');
    const verb = team_one.length===1 ? 'wants' : 'want';
    const content = `${challengers} ${verb} to challenge ${opponents} to a ${format}.`;
    await requestJson(discord+'/channels/'+channel+'/messages',{method:'POST',
      headers:{...discordJson,Authorization:'Bot '+env.DISCORD_BOT_TOKEN},body:JSON.stringify({content,
        allowed_mentions:{parse:[],users},nonce:challenge.replaceAll('-','').slice(0,24),enforce_nonce:true,
        components:[{type:1,components:[{type:2,style:3,label:'Accept',custom_id:'hour:accept:'+challenge},
          {type:2,style:4,label:'Decline',custom_id:'hour:decline:'+challenge}]}]
      })});
    await call('mark_discord_challenge_delivered',{challenge});
  }));
}
