const base = '/api/account/age-verification';
const origin = 'https://hourclan.com';
const callback = origin + base + '/callback';
const provider = 'https://api.ageverif.com/v1/oauth2';
const stateCookie = '__Host-hourclan-age-state';
const proofCookie = '__Host-hourclan-age-proof';
const headers = {'Cache-Control':'no-store','Referrer-Policy':'no-referrer'};
const proofPattern = /^[a-f0-9]{32}\.[0-9]{10}\.[a-f0-9]{64}$/;

function readCookie(request,name) {
  const prefix = name + '=';
  const entry = request.headers.get('Cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(prefix));
  return entry?.slice(prefix.length) ?? '';
}

function cookie(name,value,lifetime) {
  return name + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + lifetime;
}

function redirect(location,cookies=[]) {
  const response = new Response(null,{status:303,headers:{...headers,Location:location}});
  for (const value of cookies) response.headers.append('Set-Cookie',value);
  return response;
}

async function proofFor(secret,expiry) {
  const nonce = crypto.randomUUID().replaceAll('-','');
  const payload = nonce + '.' + expiry;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const signature = await crypto.subtle.sign('HMAC',key,encoder.encode(payload));
  const hex = [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2,'0')).join('');
  return payload + '.' + hex;
}

async function verifiedAge(code,env) {
  const token = await fetch(provider+'/token',{
    method:'POST',
    headers:{Authorization:'Basic '+btoa(env.AGEVERIF_CLIENT_ID+':'+env.AGEVERIF_CLIENT_SECRET)},
    body:new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:callback}),
    redirect:'error',
    signal:AbortSignal.timeout(8000)
  });
  if (!token.ok) return null;
  const {access_token:accessToken} = await token.json();
  if (typeof accessToken!=='string' || !accessToken || accessToken.length>4096) return null;
  const result = await fetch(provider+'/resources?resources=verification',{
    headers:{Authorization:'Bearer '+accessToken},
    redirect:'error',
    signal:AbortSignal.timeout(8000)
  });
  if (!result.ok) return null;
  const {resources} = await result.json();
  if (resources?.verified!==true || !Number.isInteger(resources.age_threshold) ||
      resources.age_threshold<18 || !Number.isInteger(resources.expires_at)) return null;
  return resources.expires_at;
}

export async function ageVerificationRequest(request,env) {
  const url = new URL(request.url);
  if (url.origin!==origin) return new Response(null,{status:404,headers});
  if (request.method!=='GET') return new Response(null,{status:405,headers:{...headers,Allow:'GET'}});
  const enabled = env.AGEVERIF_ENABLED==='true';
  const required = env.AGEVERIF_REQUIRED==='true';
  const configured = enabled && env.AGEVERIF_CLIENT_ID && env.AGEVERIF_CLIENT_SECRET &&
    /^[a-f0-9]{64}$/.test(env.AGEVERIF_PROOF_SECRET ?? '');
  if (url.pathname===base+'/status') {
    if (required && !configured) return Response.json({enabled:true},{status:503,headers});
    const proof = configured ? readCookie(request,proofCookie) : '';
    const valid = proofPattern.test(proof) && Number(proof.split('.')[1])>Date.now()/1000;
    return Response.json({enabled:required,verified:valid,proof:required && valid ? proof : null},{headers});
  }
  if (!configured) return new Response(null,{status:503,headers});
  if (url.pathname===base+'/start') {
    const state = crypto.randomUUID();
    const authorization = new URL(provider+'/checker');
    authorization.search = new URLSearchParams({
      response_type:'code',client_id:env.AGEVERIF_CLIENT_ID,redirect_uri:callback,scope:'read',state
    });
    return redirect(authorization.href,[cookie(stateCookie,state,600),cookie(proofCookie,'',0)]);
  }
  if (url.pathname!==base+'/callback') return new Response(null,{status:404,headers});
  const cleared = cookie(stateCookie,'',0);
  const retry = () => redirect('/#account?age-verification=retry',[cleared]);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!state || state!==readCookie(request,stateCookie) || !code || code.length>2048) return retry();
  try {
    const expiry = await verifiedAge(code,env);
    const now = Math.floor(Date.now()/1000);
    const proofExpiry = Math.min(now+900,expiry ?? 0);
    if (proofExpiry<=now) return retry();
    const proof = await proofFor(env.AGEVERIF_PROOF_SECRET,proofExpiry);
    return redirect('/#account?age-verification=complete',[cleared,cookie(proofCookie,proof,proofExpiry-now)]);
  } catch {
    return retry();
  }
}
