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

function providerInteger(value) {
  if (typeof value==='string' && /^[0-9]{1,15}$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value>=0 ? value : null;
}

function resultExpiry(resources,now) {
  const value = resources.expires_at;
  if (value==null) {
    const remaining = providerInteger(resources.expires_in);
    return remaining===null ? null : now+Math.min(remaining,900);
  }
  const epoch = providerInteger(value);
  if (epoch===null) return null;
  return epoch>=1e12 ? Math.floor(epoch/1000) : epoch;
}

async function verifiedAge(code,env) {
  const clientId = env.AGEVERIF_CLIENT_ID;
  const clientSecret = env.AGEVERIF_CLIENT_SECRET;
  if (typeof clientId!=='string' || typeof clientSecret!=='string') return {error:'token-config'};
  const form = new URLSearchParams({
    grant_type:'authorization_code',
    code,
    redirect_uri:callback,
    client_id:clientId.trim(),
    client_secret:clientSecret.trim()
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(),12000);
  let tokenResponse;
  try {
    tokenResponse = await fetch(provider+'/token',{
      method:'POST',
      headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded'},
      body:form.toString(),
      redirect:'manual',
      signal:controller.signal
    });
  } catch (error) {
    return {error:error?.name==='AbortError' ? 'token-timeout' : 'token-network'};
  } finally {
    clearTimeout(timeout);
  }
  if (tokenResponse.status>=300 && tokenResponse.status<400) return {error:'token-redirect'};
  const token = await tokenResponse.json().catch(() => null);
  if (tokenResponse.status===401 || tokenResponse.status===403 ||
      ['invalid_client','unauthorized_client'].includes(token?.error)) return {error:'token-auth'};
  if (!tokenResponse.ok) return {error:'token'};
  if (!token) return {error:'token-response'};
  const accessToken = token?.access_token;
  if (typeof accessToken!=='string' || !accessToken || accessToken.length>8192) return {error:'token'};

  let result;
  try {
    const response = await fetch(provider+'/resources',{
      headers:{Accept:'application/json',Authorization:'Bearer '+accessToken},
      redirect:'manual',
      signal:AbortSignal.timeout(12000)
    });
    if (!response.ok) return {error:'result'};
    result = await response.json();
  } catch {
    return {error:'result-service'};
  }
  const resources = result?.resources?.verification ?? result?.resources;
  const threshold = providerInteger(resources?.age_threshold);
  if (resources?.verified!==true || threshold===null || threshold<18) return {error:'age'};
  const expiry = resultExpiry(resources,Math.floor(Date.now()/1000));
  return expiry===null ? {error:'result-expiry'} : {expiry};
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
    return Response.json({enabled:required,available:Boolean(configured),verified:valid,proof:valid ? proof : null},{headers});
  }
  if (!configured) return new Response(null,{status:503,headers});
  if (url.pathname===base+'/start') {
    const state = crypto.randomUUID();
    const authorization = new URL(provider+'/checker');
    authorization.search = new URLSearchParams({
      response_type:'code',client_id:env.AGEVERIF_CLIENT_ID,redirect_uri:callback,scope:'read',state
    });
    return redirect(authorization.href,[cookie(stateCookie,state,1800),cookie(proofCookie,'',0)]);
  }
  if (url.pathname!==base+'/callback') return new Response(null,{status:404,headers});
  const cleared = cookie(stateCookie,'',0);
  const retry = reason => redirect('/#account?age-verification=retry&age-error='+reason,[cleared]);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!state || state!==readCookie(request,stateCookie)) return retry('session');
  if (!code || code.length>2048) return retry('cancelled');
  try {
    const {expiry,error} = await verifiedAge(code,env);
    if (error) return retry(error);
    const now = Math.floor(Date.now()/1000);
    const proofExpiry = Math.min(now+900,expiry);
    if (proofExpiry<=now) return retry('expired');
    const proof = await proofFor(env.AGEVERIF_PROOF_SECRET,proofExpiry);
    return redirect('/#account?age-verification=complete',[cleared,cookie(proofCookie,proof,proofExpiry-now)]);
  } catch {
    return retry('service');
  }
}
