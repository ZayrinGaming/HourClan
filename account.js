(() => {
  const projectUrl = 'https://ozebgrshnucrjodqnely.supabase.co';
  const accountUrl = 'https://hourclan.com/Account.html';
  const publishableKey = 'sb_publishable_orYnu7YLIl6R_iVaHNMy5Q_N7ybc2jY';

  async function observe({button, points, onSession, onReady, onError, verifyMember=false, sessionOnly=false}) {
    const memberPage = document.body.dataset.membersOnly;
    function sendToLogin() {
      const params = new URLSearchParams(location.search);
      const embedded = window.top!==window && params.get('embed')==='1';
      params.delete('embed');
      params.delete('compact');
      const next = memberPage+(params.size ? '?'+params : '')+location.hash;
      const query = '?return='+encodeURIComponent(next);
      if (embedded) window.top.location.replace('/#account'+query);
      else location.replace('Account.html'+query);
    }
    let client;
    try {
      if (!window.supabase?.createClient) {
        await new Promise((resolve,reject) => {
          const script = document.createElement('script');
          script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
          script.onload = resolve;
          script.onerror = reject;
          document.head.append(script);
        });
      }
      client = window.supabase.createClient(projectUrl,publishableKey);
    } catch {
      if (memberPage) sendToLogin();
      else onError?.();
      return;
    }

    const balance = points?.querySelector('strong');
    let user = null;
    let balanceRequest = 0;

    async function refreshBalance() {
      if (!user) return;
      const request = ++balanceRequest;
      try {
        const {data,error} = await client.rpc('get_shop_clan_points');
        if (request === balanceRequest) balance.textContent = error || data == null ? '-' : BigInt(data).toLocaleString();
      } catch {
        if (request === balanceRequest) balance.textContent = '-';
      }
    }

    let ready = !memberPage;
    let revision = 0;
    let verifiedUser;
    let verifiedToken;
    if (ready) onReady?.(client,refreshBalance);
    client.auth.onAuthStateChange((event,session) => {
      const callback = ++revision;
      // Run page callbacks after Supabase releases its auth lock.
      setTimeout(async () => {
        if (callback!==revision) return;
        let next = session?.user ?? null;
        if (next && (memberPage || verifyMember)) {
          if (verifiedToken!==session.access_token) {
            let verified;
            try { verified = await client.auth.getUser(session.access_token); }
            catch { verified = null; }
            if (callback!==revision) return;
            verifiedUser = verified?.data?.user ?? null;
            verifiedToken = verifiedUser ? session.access_token : undefined;
          }
          next = verifiedUser?.id===next.id ? verifiedUser : null;
        }
        if (memberPage && !next) {
          document.body.dataset.membersOnly = memberPage;
          sendToLogin();
          return;
        }
        if (!ready) {
          ready = true;
          onReady?.(client,refreshBalance);
        }
        if (memberPage) delete document.body.dataset.membersOnly;
        for (const link of document.querySelectorAll('[data-member-link]')) link.hidden = !next;
        for (const link of document.querySelectorAll('[data-guest-link]')) link.hidden = Boolean(next);
        const changed = user?.id !== next?.id;
        user = next;
        if (button) button.textContent = user ? 'Account' : 'Login';
        if (sessionOnly) {
          if (changed || event === 'INITIAL_SESSION' || event === 'USER_UPDATED') onSession?.(user);
          return;
        }
        points.hidden = !user;
        if (changed) {
          ++balanceRequest;
          balance.textContent = '-';
        }
        if (user) void refreshBalance();
        if (changed || event === 'INITIAL_SESSION' || event === 'USER_UPDATED') onSession?.(user);
      },0);
    });
  }

  function connect({points, profile, onSession, onReady}) {
    const title = document.querySelector('#account-title');
    const name = document.querySelector('#profile-name');
    const status = document.querySelector('#login-status');
    const panel = document.querySelector('[data-account-forms]');
    panel.innerHTML = `
      <form>
        <label>Email <input name="email" type="email" autocomplete="username" required></label>
        <label>Gamertag <input name="gamertag" maxlength="32" autocomplete="nickname" disabled required></label>
        <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
        <label hidden>Unique Signup Code <input name="signup_code" type="text" autocomplete="off" maxlength="16" pattern="[0-9A-Fa-f]{16}" autocapitalize="characters" spellcheck="false" disabled required></label>
        <a class="button" data-verify-age href="/api/account/age-verification/start" target="_top" hidden>Verify age with AgeVerif</a>
        <button class="button primary" type="submit">Sign in</button>
        <div class="account-actions">
          <button class="button" type="button" data-email-link>Email me a sign-in link</button>
          <button class="button" type="button" data-account-mode>Create an account</button>
        </div>
      </form>`;
    const form = panel.querySelector('form');
    const {email, gamertag, password, signup_code} = form.elements;
    const submit = form.querySelector('[type="submit"]');
    const emailLink = form.querySelector('[data-email-link]');
    const mode = form.querySelector('[data-account-mode]');
    const verifyAge = form.querySelector('[data-verify-age]');
    let client;
    let user = null;
    let creating = false;
    let busy = false;
    let modeRevision = 0;

    async function readAgeStatus() {
      const response = await fetch('/api/account/age-verification/status',{cache:'no-store'});
      if (!response.ok) throw new Error('Age verification is unavailable.');
      return response.json();
    }

    async function showAgeStatus() {
      const request = modeRevision;
      try {
        const {enabled,proof} = await readAgeStatus();
        if (request!==modeRevision || !creating || busy || user || !enabled) return;
        verifyAge.hidden = Boolean(proof);
        status.textContent = proof ? 'Age verified. Complete the form to create your account.'
          : 'Verify that you are 18 or older to create your account.';
      } catch {
        if (request===modeRevision && creating && !busy && !user) {
          status.textContent = 'Could not check age verification. Try again shortly.';
        }
      }
    }

    function setMode(create) {
      ++modeRevision;
      creating = create;
      verifyAge.hidden = true;
      title.textContent = create ? 'Create an account' : 'Login';
      gamertag.closest('label').hidden = !create;
      gamertag.disabled = !create;
      signup_code.closest('label').hidden = !create;
      signup_code.disabled = !create;
      signup_code.value = '';
      password.autocomplete = create ? 'new-password' : 'current-password';
      password.minLength = create ? 8 : 0;
      password.value = '';
      submit.textContent = create ? 'Create account' : 'Sign in';
      emailLink.hidden = create;
      mode.textContent = create ? 'Back to sign in' : 'Create an account';
    }

    function lock(value) {
      busy = value;
      for (const control of [submit,emailLink,mode]) control.disabled = value;
      form.setAttribute('aria-busy', String(value));
    }

    async function authenticate(useLink) {
      if (!client || busy || user) return;
      const address = email.value.trim();
      if (!email.reportValidity()) return;
      const signedUp = creating;
      const displayName = gamertag.value.trim();
      const code = signup_code.value.trim();
      if (signedUp && !signup_code.reportValidity()) return;
      if (signedUp && !displayName) { status.textContent = 'Enter a gamertag.'; return; }
      lock(true);
      status.textContent = signedUp ? 'Creating account…' : useLink ? 'Sending sign-in link…' : 'Signing in…';
      try {
        if (signedUp) {
          const {enabled,proof} = await readAgeStatus();
          if (enabled && !proof) {
            verifyAge.hidden = false;
            status.textContent = 'Verify that you are 18 or older to create your account.';
            verifyAge.focus();
            return;
          }
          const metadata = {gamertag:displayName,signup_code:code};
          if (enabled) metadata.age_proof = proof;
          const {data,error} = await client.auth.signUp({
            email:address, password:password.value,
            options:{emailRedirectTo:accountUrl,data:metadata}
          });
          if (error) {
            if (enabled) verifyAge.hidden = false;
            if (/age verification/i.test(error.message ?? '')) {
              verifyAge.hidden = false;
              status.textContent = 'Age verification is required. Verify your age again to continue.';
              return;
            }
            status.textContent = error.code === 'signup_disabled' ? 'Account registration is currently unavailable.'
              : error.code === 'weak_password' ? 'Choose a stronger password and try again.'
              : error.code === 'over_email_send_rate_limit' ? 'Please wait before requesting another email.'
              : error.code === 'email_address_not_authorized' || /sending confirmation email/i.test(error.message ?? '')
                ? 'The email provider could not send a confirmation. Please try again later.'
              : 'Could not create the account. Check your monthly signup code and try again. If you already registered, sign in.';
            return;
          }
          if (!data.session) {
            setMode(false);
            status.textContent = 'Check your email for a confirmation link. If you already have an account, sign in.';
          }
        } else if (useLink) {
          const {error} = await client.auth.signInWithOtp({
            email:address,options:{shouldCreateUser:false,emailRedirectTo:accountUrl}
          });
          status.textContent = error ? 'Could not send a sign-in link. Check your account email and try again.' : 'Check your email for a sign-in link.';
        } else {
          const {error} = await client.auth.signInWithPassword({email:address,password:password.value});
          if (error) status.textContent = error.code === 'email_not_confirmed' ? 'Confirm your email before signing in.' : 'Sign-in failed. Check your email and password.';
        }
      } catch {
        status.textContent = 'Account service unavailable. Try again.';
      } finally {
        lock(false);
      }
    }

    const ageReturn = new URLSearchParams(location.search).get('age-verification');
    setMode(ageReturn==='complete' || ageReturn==='retry');
    panel.hidden = true;
    mode.addEventListener('click',() => {
      setMode(!creating);
      status.textContent = '';
      if (creating) void showAgeStatus();
      email.focus();
    });
    form.addEventListener('submit',event => { event.preventDefault(); void authenticate(false); });
    emailLink.addEventListener('click',() => { void authenticate(true); });
    const signOut = document.querySelector('#sign-out');
    signOut.addEventListener('click',async () => {
      signOut.disabled = true;
      try {
        const {error} = await client.auth.signOut({scope:'local'});
        if (error) throw error;
        status.textContent = '';
      } catch {
        status.textContent = 'Could not sign out. Try again.';
      } finally {
        signOut.disabled = false;
      }
    });

    status.textContent = 'Loading account service…';
    void observe({
      points,
      onReady(accountClient,refreshBalance) {
        client = accountClient;
        status.textContent = '';
        if (creating) void showAgeStatus();
        onReady?.(client,refreshBalance);
      },
      onSession(sessionUser) {
        const changed = user?.id !== sessionUser?.id;
        user = sessionUser;
        panel.hidden = Boolean(user);
        profile.hidden = !user;
        name.textContent = user?.email ?? '';
        if (user) {
          title.textContent = 'Account';
          form.reset();
          if (changed) status.textContent = '';
        } else if (changed) {
          setMode(false);
        }
        onSession?.(user);
      },
      onError() {
        status.textContent = 'Account service could not load. Refresh the page to try again.';
      }
    });
  }

  window.hourClanAccount = {connect,observe};
})();
