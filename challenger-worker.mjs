const project = 'https://ozebgrshnucrjodqnely.supabase.co';
const key = 'sb_publishable_orYnu7YLIl6R_iVaHNMy5Q_N7ybc2jY';
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function empty(status) {
  return new Response(null,{status,headers:{'Cache-Control':'no-store'}});
}

async function rpc(name,id,authorization) {
  const response = await fetch(project+'/rest/v1/rpc/'+name,{
    method:'POST',headers:{apikey:key,Authorization:authorization,'Content-Type':'application/json'},
    body:JSON.stringify({challenge_id:id})
  });
  if (!response.ok) {
    return {status:response.status===401||response.status===403 ? 403 : 502};
  }
  return {status:200,data:await response.json()};
}

export default {
  async fetch(request,env) {
    const url = new URL(request.url);
    const prefix = '/api/challenger/art/';
    if (!url.pathname.startsWith(prefix)) return env.ASSETS.fetch(request);
    const id = url.pathname.slice(prefix.length);
    if (!idPattern.test(id)) return empty(404);
    if (request.method!=='GET' && request.method!=='POST') return empty(405);
    const authorization = request.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ') || authorization.length>6000) return empty(401);
    try {
      const permission = await rpc('clan_challenge_art_visible',id,authorization);
      if (permission.status!==200) return empty(permission.status);
      if (!permission.data) return empty(404);
      const object = env.CHALLENGE_POSTERS.get(env.CHALLENGE_POSTERS.idFromName(id));
      const existing = await object.fetch('https://poster.internal/art');
      if (request.method==='GET' || existing.ok) return existing;
      const claim = await rpc('claim_clan_challenge_art',id,authorization);
      if (claim.status!==200) return empty(claim.status);
      if (!claim.data) return empty(429);
      return await object.fetch('https://poster.internal/art',{
        method:'POST',headers:{'X-Challenge-Mode':claim.data}
      });
    } catch { return empty(502); }
  }
};

export class ChallengePoster {
  constructor(state,env) {
    this.storage = state.storage;
    this.ai = env.AI;
  }

  async fetch(request) {
    const existing = await this.storage.get('image');
    if (existing) return this.imageResponse(existing);
    if (request.method!=='POST') return empty(404);
    const mode = request.headers.get('X-Challenge-Mode');
    if (mode!=='1v1' && mode!=='2v2') return empty(400);
    const sides = mode==='2v2' ? 'two silhouettes on each side' : 'one silhouette on each side';
    const prompt = 'Square esports matchup poster artwork, composed as a dramatic split face-off with '+sides+
      ', facing inward. Left side fiery molten gold, powerful animal-mascot inspired competitors, a rocky waterfall and gold sparks. '+
      'Right side crimson lightning, original armored fantasy champions, a red moon and distant stepped rooftops. '+
      'Dense cinematic detail, dramatic rim lighting, torn textures and deep black shadows. '+
      'Leave clear dark areas at the top for the title and at the bottom for player names. No text, no letters, no real logos.';
    const result = await this.ai.run('@cf/black-forest-labs/flux-1-schnell',{prompt,steps:4});
    if (typeof result?.image!=='string') return empty(502);
    const bytes = Uint8Array.from(atob(result.image),char=>char.charCodeAt(0));
    if (bytes[0]!==255 || bytes[1]!==216 || bytes[2]!==255 || bytes.byteLength>1900000) return empty(502);
    await this.storage.put('image',bytes);
    return this.imageResponse(bytes);
  }

  imageResponse(bytes) {
    return new Response(bytes,{headers:{'Content-Type':'image/jpeg','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  }
}
