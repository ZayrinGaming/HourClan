const reopeningTime = '2027-01-01T00:00:00-05:00';
export const siteReopensAt = Date.parse(reopeningTime);

export function isMaintenanceRoute(path) {
  return /^\/(?:index(?:\.html)?|account(?:\.html)?)?\/?$/i.test(path) ||
    path.startsWith('/api/account/');
}

export function maintenanceResponse(request,url,now) {
  const headers = {
    'Cache-Control':'no-store',
    'Retry-After':new Date(siteReopensAt).toUTCString()
  };
  if (url.pathname.startsWith('/api/') || !['GET','HEAD'].includes(request.method)) {
    return Response.json({message:'H.O.U.R. Clan is down for scheduled maintenance.'},{status:503,headers});
  }

  headers['Content-Type'] = 'text/html; charset=utf-8';
  const page = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Under Maintenance | H.O.U.R. Clan</title>
  <style>
    :root { color-scheme:dark; --gold:#e9c270; --ink:#f6efdf; }
    * { box-sizing:border-box; }
    body { margin:0; min-height:100vh; min-height:100svh; display:grid; place-items:center; padding:1rem;
      background:radial-gradient(ellipse at 50% 0%,#292116,#0b0a08 65%); color:var(--ink); font:1rem/1.5 system-ui,sans-serif; }
    main { width:min(100%,43rem); text-align:center; padding:clamp(1.125rem,5vw,3rem);
      border:1px solid #8f7240; background:#100e0c; box-shadow:0 1rem 4rem #0008; }
    .brand { margin:0; color:var(--gold); font-weight:800; letter-spacing:.22em; }
    h1 { margin:.6rem 0 .9rem; font:700 clamp(2.2rem,7vw,4.5rem)/1 Georgia,serif; }
    p { margin:.75rem auto; max-width:34ch; }
    .date { color:var(--gold); }
    dl { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:clamp(.25rem,2vw,.75rem); margin:1.75rem 0 0; }
    dl[hidden] { display:none; }
    dl div { display:flex; flex-direction:column-reverse; padding:.55rem .12rem; border:1px solid #594627; }
    dt { font-size:clamp(.65rem,2.6vw,.825rem); }
    dd { margin:0; color:var(--gold); font-size:clamp(1.4rem,7vw,2.8rem); font-weight:800; font-variant-numeric:tabular-nums; }
  </style>
</head>
<body>
  <main>
    <p class="brand">H.O.U.R. CLAN</p>
    <h1>Under Maintenance</h1>
    <p>We’re getting the new H.O.U.R. Clan website ready. Sign-in and account access are paused until launch.</p>
    <p class="date">Reopens <time datetime="${reopeningTime}">January 1, 2027 at midnight Eastern</time></p>
    <dl id="countdown" aria-label="Time until the site reopens" hidden>
      <div><dt>Days</dt><dd>00</dd></div>
      <div><dt>Hours</dt><dd>00</dd></div>
      <div><dt>Minutes</dt><dd>00</dd></div>
      <div><dt>Seconds</dt><dd>00</dd></div>
    </dl>
  </main>
  <script>
    const countdown = document.getElementById('countdown');
    const numbers = countdown.querySelectorAll('dd');
    const remainingAtLoad = ${siteReopensAt-now};
    const start = performance.now();

    function tick() {
      const remaining = Math.ceil((remainingAtLoad - (performance.now() - start)) / 1000);
      if (remaining <= 0) {
        location.replace('/');
        return;
      }
      const values = [Math.floor(remaining / 86400), Math.floor(remaining / 3600) % 24,
                      Math.floor(remaining / 60) % 60, remaining % 60];
      numbers.forEach((number,index) => {
        const value = String(values[index]).padStart(2,'0');
        if (number.textContent !== value) number.textContent = value;
      });
      setTimeout(tick,250);
    }
    countdown.hidden = false;
    tick();
  </script>
</body>
</html>`;
  return new Response(request.method==='HEAD' ? null : page,{status:503,headers});
}
