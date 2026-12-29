export { GamingAccounts } from './gaming-accounts-worker.mjs';
export { MerchAnnouncements } from './merch-announcements-worker.mjs';
import { discordChallengeRequest, sendDiscordChallenges } from './discord-challenges-worker.mjs';

import { ageVerificationRequest } from './age-verification-worker.mjs';

const project = 'https://ozebgrshnucrjodqnely.supabase.co';
const key = 'sb_publishable_orYnu7YLIl6R_iVaHNMy5Q_N7ybc2jY';
const maxImageBytes = 4000000;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function empty(status) {
  return new Response(null,{status,headers:{'Cache-Control':'no-store'}});
}

function artworkError(stage,status=502) {
  return Response.json({stage},{status,headers:{'Cache-Control':'no-store'}});
}

function imageType(bytes) {
  if (bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return 'image/jpeg';
  if (bytes[0]===137 && bytes[1]===80 && bytes[2]===78 && bytes[3]===71 &&
      bytes[4]===13 && bytes[5]===10 && bytes[6]===26 && bytes[7]===10) return 'image/png';
  if (bytes[0]===82 && bytes[1]===73 && bytes[2]===70 && bytes[3]===70 &&
      bytes[8]===87 && bytes[9]===69 && bytes[10]===66 && bytes[11]===80) return 'image/webp';
  return null;
}

async function readUpload(request,limit=maxImageBytes) {
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const {value,done} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size>limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk,offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function decodeImage(result) {
  if (result instanceof Response) {
    if (!result.ok) return null;
    if (result.headers.get('Content-Type')?.startsWith('image/')) return new Uint8Array(await result.arrayBuffer());
    result = await result.json();
  }
  const image = result?.image ?? result?.result?.image;
  if (typeof image!=='string' || image.length>5600000) return null;
  const encoded = image.replace(/^data:image\/(?:jpeg|png|webp);base64,/i,'');
  if (typeof Uint8Array.fromBase64==='function') return Uint8Array.fromBase64(encoded);
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i=0;i<binary.length;i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function rpc(name,input,authorization) {
  const response = await fetch(project+'/rest/v1/rpc/'+name,{
    method:'POST',headers:{apikey:key,Authorization:authorization,'Content-Type':'application/json'},
    body:JSON.stringify(input)
  });
  if (!response.ok) {
    return {status:response.status===401||response.status===403 ? 403 : 502};
  }
  return {status:200,data:await response.json()};
}

export default {
  scheduled(_event,env,ctx) {
    ctx.waitUntil(sendDiscordChallenges(env,project));
    if (env.DISCORD_MERCH_WEBHOOK) {
      const announcements = env.MERCH_ANNOUNCEMENTS.get(env.MERCH_ANNOUNCEMENTS.idFromName('shop'));
      ctx.waitUntil(announcements.fetch('https://merch.internal/announce',{method:'POST'}).then(response=>{
        if (!response.ok) throw new Error('Merch announcements failed ('+response.status+')');
      }));
    }
  },
  async fetch(request,env,ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/account/age-verification/')) return ageVerificationRequest(request,env);
    if (url.pathname.startsWith('/api/discord/')) return discordChallengeRequest(request,env,ctx,project,key,readUpload);
    if (url.pathname==='/' && url.searchParams.get('classic')!=='1' &&
        (request.method==='GET' || request.method==='HEAD')) {
      url.pathname = '/Esports';
      return env.ASSETS.fetch(new Request(url,request));
    }
    if (url.pathname==='/api/account/gaming' || url.pathname.startsWith('/api/account/gaming/')) {
      const authorization = request.headers.get('Authorization');
      if (!authorization?.startsWith('Bearer ') || authorization.length>6000) return empty(401);
      try {
        const profile = await fetch(project+'/auth/v1/user',{
          headers:{apikey:key,Authorization:authorization},signal:AbortSignal.timeout(8000)
        });
        if (!profile.ok) return empty(profile.status>=500 ? 502 : 401);
        const {id} = await profile.json();
        if (typeof id!=='string' || !idPattern.test(id)) return empty(401);
        const route = url.pathname.slice('/api/account/gaming'.length) || '/';
        const body = request.body ? await readUpload(request,8192) : undefined;
        if (body===null) return empty(413);
        const object = env.GAMING_ACCOUNTS.get(env.GAMING_ACCOUNTS.idFromName(id));
        return await object.fetch('https://gaming.internal'+route,{method:request.method,body});
      } catch { return empty(502); }
    }
    const prefix = '/api/challenger/art/';
    if (!url.pathname.startsWith(prefix)) return env.ASSETS.fetch(request);
    const id = url.pathname.slice(prefix.length).toLowerCase();
    if (!idPattern.test(id)) return empty(404);
    if (!['GET','POST','PUT'].includes(request.method)) return empty(405);
    const authorization = request.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ') || authorization.length>6000) return empty(401);
    try {
      const permission = await rpc('clan_challenge_art_visible',{challenge_id:id},authorization);
      if (permission.status!==200) return empty(permission.status);
      if (!permission.data) return empty(404);
      const object = env.CHALLENGE_POSTERS.get(env.CHALLENGE_POSTERS.idFromName(id));
      if (request.method==='PUT') {
        const challenge = await rpc('list_clan_challenges',{chosen_id:id},authorization);
        if (challenge.status!==200) return empty(challenge.status);
        if (challenge.data?.[0]?.can_generate!==true) return artworkError('permission',403);
        if (Number(request.headers.get('Content-Length'))>maxImageBytes) return artworkError('file-size',413);
        if (!request.body) return artworkError('image-format',415);
        const bytes = await readUpload(request);
        if (!bytes) return artworkError('file-size',413);
        if (!imageType(bytes)) return artworkError('image-format',415);
        return await object.fetch('https://poster.internal/art',{method:'PUT',body:bytes});
      }
      const existing = await object.fetch('https://poster.internal/art');
      if (request.method==='GET' || existing.ok) return existing;
      const claim = await rpc('claim_clan_challenge_art',{challenge_id:id},authorization);
      if (claim.status!==200) return empty(claim.status);
      if (!claim.data) return artworkError('cooldown',429);
      const challenge = await rpc('list_clan_challenges',{chosen_id:id},authorization);
      if (challenge.status!==200) return artworkError('matchup',challenge.status);
      const matchup = challenge.data?.[0];
      if (!matchup || matchup.mode!==claim.data) return artworkError('matchup',404);
      const prompt = buildPosterPrompt(id,matchup);
      return await object.fetch('https://poster.internal/art',{
        method:'POST',body:prompt
      });
    } catch { return artworkError('connection'); }
  }
};

export class ChallengePoster {
  constructor(state,env) {
    this.storage = state.storage;
    this.ai = env.AI;
  }

  async fetch(request) {
    if (request.method==='PUT') {
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (bytes.byteLength>maxImageBytes) return artworkError('file-size',413);
      if (!imageType(bytes)) return artworkError('image-format',415);
      return this.saveImage(bytes,'upload');
    }
    let existing;
    try { existing = await this.storage.get(['image','artwork-source']); }
    catch { return artworkError('storage-read'); }
    if (existing.has('image')) {
      return this.imageResponse(new Uint8Array(existing.get('image')),existing.get('artwork-source'));
    }
    if (request.method!=='POST') return empty(404);
    const prompt = await request.text();
    if (!prompt || prompt.length>2048) return empty(400);
    let result;
    try { result = await this.ai.run('@cf/black-forest-labs/flux-1-schnell',{prompt,steps:4}); }
    catch { return artworkError('generation'); }
    let bytes;
    try { bytes = await decodeImage(result); }
    catch { return artworkError('decode'); }
    if (!bytes || bytes.byteLength>maxImageBytes || !imageType(bytes)) return artworkError('image-format');
    return this.saveImage(bytes,'generate');
  }

  async saveImage(bytes,source) {
    try {
      const existing = await this.storage.transaction(async txn=>{
        const saved = await txn.get(['image','artwork-source']);
        if (!saved.has('image')) await txn.put({image:bytes.buffer,'artwork-source':source});
        return saved;
      });
      if (!existing.has('image')) return this.imageResponse(bytes,source);
      const savedSource = existing.get('artwork-source');
      if (source==='upload' && savedSource!=='upload') return artworkError('artwork-exists',409);
      return this.imageResponse(new Uint8Array(existing.get('image')),savedSource);
    } catch { return artworkError('storage-write'); }
  }

  imageResponse(bytes,source) {
    const contentType = imageType(bytes);
    if (!contentType) return artworkError('image-format');
    return new Response(bytes,{headers:{
      'Content-Type':contentType,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'X-Artwork-Source':source==='upload' ? 'upload' : 'generate'
    }});
  }
}

const motifs = [
  [/tiger|lion|panther|leopard/i,'an armored big-cat operator with a feline visor'],
  [/wolf|fox|coyote/i,'a lupine tracker with a fur-lined recon suit'],
  [/dragon|drake|serpent|cobra|snake/i,'a reptilian warlord in scaled plate'],
  [/bear|panda|grizzly/i,'a heavy ursine guardian in reinforced armor'],
  [/hawk|eagle|raven|crow|owl|falcon/i,'an avian scout in a feathered flight helmet'],
  [/shark|orca|kraken|squid/i,'an abyssal diver with marine armor and a glowing respirator'],
  [/samurai|ronin|ninja|shogun/i,'a masked ronin in futuristic samurai armor'],
  [/ghost|phantom|reaper|demise|wraith/i,'a spectral warrior with a shredded mantle'],
  [/robot|cyber|android|mech/i,'a cybernetic operator built from segmented alloys'],
  [/flame|blaze|inferno|ember|fire/i,'a heat-scarred fire guardian in blackened ceramic armor'],
  [/frost|glacier|winter|snow|frozen/i,'a frostborne sentinel with a crystal visor'],
  [/storm|thunder|lightning|volt/i,'a storm ranger wearing a charged exoskeleton'],
  [/shadow|void|night|eclipse/i,'a shadow operative in layered stealth gear'],
  [/viking|odin|thor/i,'a Nordic chieftain in battle-worn plate'],
  [/cowboy|outlaw|sheriff/i,'a frontier gunslinger in a dust-coated duster'],
  [/knight|paladin|king|queen/i,'a royal knight in engraved tournament armor'],
  [/bigfoot|yeti|sasquatch/i,'a towering cryptid wearing wilderness expedition gear'],
  [/moon|solar|star|cosmic|nebula/i,'a zero-gravity marine in a sealed astronaut helmet'],
  [/steel|metal|iron|blade/i,'a forged-steel mercenary with industrial plate armor'],
  [/skull|bone|undead|zombie/i,'an undead sentinel with a skeletal faceplate']
];
const archetypes = [
  'a tactical scout in modular body armor','a desert mercenary with a battered flight helmet',
  'an armored robot with a faceted metal face','a mythic guardian with runic plate',
  'a futuristic bounty hunter in layered ceramic armor','a wasteland survivor in salvaged armor',
  'a cosmic knight in a mirrored faceplate','a spectral recon operative in a weathered cloak',
  'a volcanic sentinel in sculpted obsidian armor','a techno-samurai in woven carbon armor',
  'a space marine in a vintage pressure suit','a forest ranger in leaf-patterned field armor',
  'a clockwork warrior in brass exoskeleton armor','a nomadic ice sentinel in a rugged expedition suit'
];
const environments = [
  'misty jungle ruins','a snow-covered mountain pass','a shattered city skyline','a moonlit temple',
  'a frozen harbor','a rust-colored desert canyon','a volcanic caldera','a neon industrial district',
  'a haunted forest','a storm-battered fortress','a derelict orbital station','a flooded subway',
  'a cavernous shipyard','an abandoned coastal compound','a broken glass greenhouse','a mountain citadel'
];
const palettes = [
  ['molten gold','crimson red'],['electric cyan','burnt orange'],['violet','acid green'],
  ['glacial blue','ember red'],['rose magenta','jade green'],['bright amber','deep indigo'],
  ['slate blue','coral red'],['silver white','ultraviolet'],['copper','emerald']
];
const effects = ['arcing lightning','orange embers','razor-thin ice crystals','volumetric smoke',
  'supernatural wisps','blowing sand','swirling shadows','metallic shrapnel','cosmic dust','scattering rain'];
const stances = ['in a low ready stance','in a defiant three-quarter stance','with a braced forward lean',
  'striding into frame','turning sharply toward the center','standing tall with shoulders squared'];
const accents = ['a scratched shoulder emblem','a red hourglass shoulder patch','a brushed-metal hourglass badge',
  'a crimson hourglass etched into the chest plate','a small red hourglass on the helmet'];
const equipment = ['an angular helmet and climbing harness','layered gauntlets and a weathered utility belt',
  'an illuminated visor and armored shoulder pads','a face guard and asymmetrical elbow armor',
  'a sealed respirator and reinforced field gloves','high-collared armor and a compact shoulder rig'];

function randomSource(value) {
  let state = 2166136261;
  for (const char of value) state = Math.imul(state ^ char.codePointAt(0),16777619) >>> 0;
  return () => {
    state = (Math.imul(state,1664525)+1013904223) >>> 0;
    return state/4294967296;
  };
}

function pick(items,next,excluded) {
  const available = excluded ? items.filter(item=>!excluded.has(item)) : items;
  return available[Math.floor(next()*available.length)];
}

export function buildPosterPrompt(id,match) {
  const next = randomSource(id);
  const colors = pick(palettes,next).slice();
  if (next()<.5) colors.reverse();
  const usedOperators = new Set();
  const usedPoses = new Set();
  const usedScenes = new Set();
  const usedEffects = new Set();
  const describeSide = (names,index) => {
    const scene = pick(environments,next,usedScenes);
    const effect = pick(effects,next,usedEffects);
    usedScenes.add(scene);
    usedEffects.add(effect);
    const players = names.map((name,slot)=>{
      const variant = randomSource([id,index,slot,name].join(':'));
      const motif = motifs.find(([pattern])=>pattern.test(name))?.[1];
      const operator = motif && !usedOperators.has(motif) ? motif : pick(archetypes,variant,usedOperators);
      const stance = pick(stances,variant,usedPoses);
      usedOperators.add(operator);
      usedPoses.add(stance);
      return operator+' '+stance+', '+pick(equipment,variant)+', '+pick(accents,variant);
    });
    return (index===0 ? 'LEFT' : 'RIGHT')+': '+colors[index]+' light, '+scene+', '+effect+'. '+players.join('; ')+'.';
  };
  const count = match.mode==='2v2' ? 'Exactly two distinct operators on each side (four total)' : 'Exactly one distinct operator on each side';
  return [
    'Square edge-to-edge cinematic HOUR Clan esports matchup artwork. '+count+', balanced in scale and facing inward.',
    describeSide(match.team_one_names,0),describeSide(match.team_two_names,1),
    'Colliding contrasting energy divides the center. Sparks, debris, hard rim light, volumetric atmosphere, realistic textures, dense AAA promotional illustration.',
    'Keep the top, upper-right corner and lower fifth dark for overlay typography. No text, numbers, extra people, watermarks, or borders.'
  ].join(' ');
}

