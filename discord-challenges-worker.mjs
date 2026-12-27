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

const easternClock = new Intl.DateTimeFormat('en-CA',{
  timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
});

export function challengeStart(date,time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time ?? '')) return null;
  const wall = `${date}T${time}`;
  const base = Date.parse(wall+'Z');
  if (!Number.isFinite(base) || new Date(base).toISOString().slice(0,16)!==wall) return null;
  const matches = [4,5].map(offset=>new Date(base+offset*3600000)).filter(instant=>{
    const parts = Object.fromEntries(easternClock.formatToParts(instant).map(part=>[part.type,part.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`===wall;
  });
  return matches.length===1 ? matches[0].toISOString() : null;
}

const privateReply = content => json({type:4,data:{content,flags:64,allowed_mentions:{parse:[]}}});

function deferredReply(ctx,payload,run) {
  ctx.waitUntil((async()=>{
    let content;
    try { content=await run(); } catch { content='Discord could not update the challenge. Try again.'; }
    await requestJson(discord+'/webhooks/'+payload.application_id+'/'+encodeURIComponent(payload.token)+'/messages/@original',{
      method:'PATCH',headers:discordJson,body:JSON.stringify({content,allowed_mentions:{parse:[]}})
    }).catch(()=>{});
  })());
  return json({type:5,data:{flags:64}});
}

function slashChallenge(payload,actor,ctx,call) {
  const options=Object.fromEntries((payload.data.options ?? []).map(({name,value})=>[name,value]));
  if (!discordId.test(payload.id ?? '') || !discordId.test(options.player ?? '') || options.player===actor) {
    return privateReply('Choose another player to challenge.');
  }
  const start=challengeStart(options.date,options.time);
  if (!start || Date.parse(start)<=Date.now()) return privateReply('Choose a valid future date and time in Eastern Time. Use YYYY-MM-DD and 24-hour HH:MM.');
  const stable='d15c0ad'+payload.id.padStart(25,'0');
  const requestId=`${stable.slice(0,8)}-${stable.slice(8,12)}-${stable.slice(12,16)}-${stable.slice(16,20)}-${stable.slice(20)}`;
  return deferredReply(ctx,payload,async()=>{
    const result=await call('start_discord_1v1',{request_id:requestId,challenger_id:actor,opponent_id:options.player,
      proposed_start:start,guild_id:payload.guild_id,channel_id:payload.channel_id});
    const messages={
      'wrong-channel':'Use /challenge in the #challenger channel.',
      'invalid-time':'Choose a future date and time within the next year.',
      'link-account':'Link Discord to your HourClan account first: '+site+'/Account.html',
      'opponent-unlinked':'That player must link Discord to their HourClan account before they can be challenged.',
      'self-challenge':'Choose another player to challenge.'
    };
    if (result?.status==='created' && uuid.test(result.id)) {
      return `**1v1 invitation queued**\nProposed for <t:${Math.floor(Date.parse(start)/1000)}:F>. Once your opponent accepts, open Challenger to confirm the time.\n[Open Challenger](${site}/Challenger.html?challenge=${result.id})`;
    }
    return messages[result?.status] ?? result?.message ?? 'Could not create the challenge. Try again.';
  });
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
  if (payload.application_id!==env.DISCORD_CLIENT_ID) return json({},400);
  const actor = payload.member?.user?.id;
  if (![actor,payload.guild_id,payload.channel_id].every(id=>discordId.test(id ?? ''))) return privateReply('This challenge action is unavailable.');
  if (payload.type===2 && payload.data?.name==='challenge') return slashChallenge(payload,actor,ctx,call);
  if (payload.type!==3) return json({},400);
  const [,decision,challenge] = /^(?:hour):(accept|decline):([\da-f-]+)$/i.exec(payload.data?.custom_id ?? '') ?? [];
  if (!uuid.test(challenge ?? '')) return privateReply('This challenge action is unavailable.');
  return deferredReply(ctx,payload,async()=>{
    const messages = {
      accepted:'**Everyone accepted.** Open Challenger to propose or confirm the match time.',
      waiting:'**You accepted.** Scheduling opens after the other invited players accept.',
      declined:'**Challenge declined.** This match invitation is now closed.',
      'link-account':'Link Discord under Account on HourClan.com, then use the invitation buttons again.',
      inactive:'This challenge has already ended.',
      unavailable:'This button is only available to players invited to this challenge.'
    };
    const result = await call('respond_to_discord_challenge',{challenge,account_id:actor,decision,
      guild_id:payload.guild_id,channel_id:payload.channel_id});
    const link = result==='link-account' ? site+'/Account.html' : site+'/Challenger.html?challenge='+challenge;
    const label = result==='link-account' ? 'Open Account' : 'Open Challenger';
    return (messages[result] ?? 'Could not update the challenge. Try again.')+`\n[${label}](${link})`;
  });
}

async function registerChallengeCommand(request,env,project,key) {
  const authorization=request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ') || authorization.length>6000) return json({},401);
  const allowed=await database(project,key,'is_shop_owner',{},authorization).catch(()=>false);
  if (allowed!==true) return json({},403);
  const settings=await database(project,key,'read_clan_discord_settings',{},authorization);
  const [,guild]=/^https:\/\/discord\.com\/channels\/(\d{17,25})\/\d{17,25}\/?$/.exec(settings?.challenger ?? '') ?? [];
  if (!guild) return json({error:'Save the Challenger channel link first.'},400);
  if (!env.DISCORD_BOT_TOKEN || !discordId.test(env.DISCORD_CLIENT_ID ?? '')) return json({error:'Discord bot credentials are missing.'},503);
  const command=await requestJson(`${discord}/applications/${env.DISCORD_CLIENT_ID}/guilds/${guild}/commands`,{
    method:'POST',headers:{...discordJson,Authorization:'Bot '+env.DISCORD_BOT_TOKEN},body:JSON.stringify({
      name:'challenge',description:'Start a HOUR Clan 1v1 with a proposed match time',type:1,options:[
        {name:'player',description:'The Discord member you want to challenge',type:6,required:true},
        {name:'date',description:'Match date in Eastern Time (YYYY-MM-DD)',type:3,required:true,min_length:10,max_length:10},
        {name:'time',description:'Match time in Eastern Time (24-hour HH:MM)',type:3,required:true,min_length:5,max_length:5}
      ]
    })
  });
  return json({registered:command?.name==='challenge' && discordId.test(command.id ?? '')});
}

export async function discordChallengeRequest(request,env,ctx,project,key,readUpload) {
  const url = new URL(request.url);
  const secret = env.DISCORD_SUPABASE_SECRET;
  const call = (name,args) => database(project,secret,name,args);
  try {
    if (url.pathname==='/api/discord/interactions' && request.method==='POST') return await interaction(request,env,ctx,call,readUpload);
    if (url.pathname==='/api/discord/register-challenge' && request.method==='POST') return await registerChallengeCommand(request,env,project,key);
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
  return (name || 'Clan member').replace(/\s+/g,' ').replace(/([\\`*_~|\[\]<>])/g,'\\$1').replace(/@/g,'@\u200b');
}

function challengeInvite({challenge,format,team_one,team_two,mentions,starts_at}) {
  const players = team => team.map(challengePlayer).join('\n');
  const teamMatch = format==='2v2';
  const users = [...new Set(mentions.filter(id=>discordId.test(id)))];
  const start = starts_at ? Math.floor(Date.parse(starts_at)/1000) : NaN;
  const url = site+'/Challenger.html?challenge='+challenge;
  return {
    ...(users.length ? {content:'Invited: '+users.map(id=>'<@'+id+'>').join(' ')} : {}),
    allowed_mentions:{parse:[],users},
    nonce:challenge.replaceAll('-','').slice(0,24),
    enforce_nonce:true,
    embeds:[{
      color:0x8e54c7,
      title:teamMatch ? '2v2 Challenge Invitation' : '1v1 Challenge Invitation',
      fields:[
        {name:teamMatch ? 'Challenging team' : 'Challenger',value:players(team_one),inline:true},
        {name:teamMatch ? 'Invited team' : 'Opponent',value:players(team_two),inline:true},
        {name:'Match time',value:Number.isFinite(start) ? `<t:${start}:F> · Proposed` : 'Choose a time after everyone accepts.'},
        {name:'How to respond',value:'Invited players can accept or decline below. Once everyone accepts, use **Open Challenger** to confirm the match time.'}
      ]
    }],
    components:[{type:1,components:[
      {type:2,style:3,label:'Accept',custom_id:'hour:accept:'+challenge},
      {type:2,style:2,label:'Decline',custom_id:'hour:decline:'+challenge},
      {type:2,style:5,label:'Open Challenger',url}
    ]}]
  };
}

export async function sendDiscordChallenges(env,project) {
  if (!env.DISCORD_BOT_TOKEN || !env.DISCORD_SUPABASE_SECRET) return;
  const call = (name,args) => database(project,env.DISCORD_SUPABASE_SECRET,name,args);
  const notifications = await call('claim_discord_challenge_command_announcements',{});
  await Promise.allSettled(notifications.map(async notification=>{
    const {challenge,channel} = notification;
    if (!uuid.test(challenge) || !discordId.test(channel)) return;
    await requestJson(discord+'/channels/'+channel+'/messages',{method:'POST',
      headers:{...discordJson,Authorization:'Bot '+env.DISCORD_BOT_TOKEN},
      body:JSON.stringify(challengeInvite(notification))});
    await call('mark_discord_challenge_delivered',{challenge});
  }));
}
