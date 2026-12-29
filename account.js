(() => {
  const projectUrl = 'https://ozebgrshnucrjodqnely.supabase.co';
  const accountUrl = 'https://hourclan.com/Account.html';
  const publishableKey = 'sb_publishable_orYnu7YLIl6R_iVaHNMy5Q_N7ybc2jY';

  const verifiedAge = user => Boolean(user?.app_metadata?.age_verified_at);

  async function readAgeStatus() {
    const response = await fetch('/api/account/age-verification/status',{cache:'no-store'});
    if (!response.ok) throw new Error('Age verification is unavailable.');
    return response.json();
  }

  async function observe({button, points, onSession, onReady, onError, verifyMember=false, sessionOnly=false, verificationPage=false}) {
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
      if (!user || !balance) return;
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
    let ageRequired;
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
        if (next && !verifiedAge(next) && ageRequired!==true) {
          try { ageRequired = (await readAgeStatus()).enabled===true; }
          catch { /* The database still controls member permissions. */ }
          if (callback!==revision) return;
        }
        const eligible = Boolean(next && (!ageRequired || verifiedAge(next)));
        if (memberPage && !eligible) {
          document.body.dataset.membersOnly = memberPage;
          sendToLogin();
          return;
        }
        if (!ready) {
          ready = true;
          onReady?.(client,refreshBalance);
        }
        if (memberPage) delete document.body.dataset.membersOnly;
        for (const link of document.querySelectorAll('[data-member-link]')) link.hidden = !eligible;
        for (const link of document.querySelectorAll('[data-guest-link]')) link.hidden = Boolean(next);
        const changed = user?.id !== next?.id || verifiedAge(user)!==verifiedAge(next);
        user = next;
        if (button) button.textContent = user ? 'Account' : 'Login';
        if (sessionOnly) {
          if (changed || event === 'INITIAL_SESSION' || event === 'USER_UPDATED') onSession?.(verificationPage || eligible ? user : null,Boolean(ageRequired));
          return;
        }
        if (points) points.hidden = !eligible;
        if (changed) {
          ++balanceRequest;
          if (balance) balance.textContent = '-';
        }
        if (eligible) void refreshBalance();
        if (changed || event === 'INITIAL_SESSION' || event === 'USER_UPDATED') onSession?.(verificationPage || eligible ? user : null,Boolean(ageRequired));
      },0);
    });
  }

  function connect({points, profile, onSession, onReady}) {
    const title = document.querySelector('#account-title');
    const name = document.querySelector('#profile-name');
    const status = document.querySelector('#login-status');
    const panel = document.querySelector('[data-account-forms]');
    const agePanel = document.getElementById('account-age-check');
    const ageStatus = document.getElementById('account-age-status');
    let claimRequest;
    let sessionRevision = 0;
    let startedAgeRedirect = false;
    panel.innerHTML = `
      <form>
        <label>Email <input name="email" type="email" autocomplete="username" required></label>
        <label>Gamertag <input name="gamertag" maxlength="32" autocomplete="nickname" disabled required></label>
        <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
        <label hidden>Unique Signup Code <input name="signup_code" type="text" autocomplete="off" maxlength="16" pattern="[0-9A-Fa-f]{16}" autocapitalize="characters" spellcheck="false" disabled required></label>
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
    let client;
    let user = null;
    let creating = false;
    let busy = false;
    function setMode(create) {
      creating = create;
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
          const metadata = {gamertag:displayName,signup_code:code,age_check_after_signup:true};
          const {data,error} = await client.auth.signUp({
            email:address, password:password.value,
            options:{emailRedirectTo:accountUrl,data:metadata}
          });
          if (error) {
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
            status.textContent = 'Check your email to confirm your account. Age verification comes next.';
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

    const ageParams = new URLSearchParams(location.search);
    const ageReturn = ageParams.get('age-verification');
    const ageErrors = new Map([
      ['session','The verification session expired or was opened in a different browser. Start again in this tab.'],
      ['cancelled','AgeVerif did not complete the check. Start again to continue.'],
      ['token','AgeVerif could not confirm the return from verification. Start again or contact HOUR CLAN if this repeats.'],
      ['token-auth','AgeVerif rejected the site’s credentials. Contact HOUR CLAN staff.'],
      ['token-service','HourClan.com could not exchange the verification code with AgeVerif. Try again shortly.'],
      ['token-config','HourClan.com’s AgeVerif credentials are misconfigured. Contact HOUR CLAN staff.'],
      ['token-network','HourClan.com could not reach AgeVerif’s server. Try again shortly.'],
      ['token-timeout','AgeVerif took too long to reply to HourClan.com. Try again shortly.'],
      ['token-redirect','AgeVerif redirected the server request unexpectedly. Contact HOUR CLAN staff.'],
      ['token-response','AgeVerif returned an unreadable response. Contact HOUR CLAN staff.'],
      ['result','AgeVerif identified you but did not return a usable result to HourClan.com. Contact HOUR CLAN staff.'],
      ['result-service','HourClan.com could not read the result from AgeVerif. Try again shortly.'],
      ['result-expiry','AgeVerif returned a result without a usable expiration. Contact HOUR CLAN staff.'],
      ['service','HourClan.com could not save the result from AgeVerif. Try again shortly.'],
      ['age','AgeVerif did not confirm that you are 18 or older. Choose another verification method.'],
      ['expired','The age confirmation expired. Start again to continue.']
    ]);
    const ageRetryMessage = ageErrors.get(ageParams.get('age-error')) ?? 'Age verification could not be completed. Start again to continue.';
    setMode(false);
    panel.hidden = true;
    mode.addEventListener('click',() => {
      setMode(!creating);
      status.textContent = '';
      email.focus();
    });
    form.addEventListener('submit',event => { event.preventDefault(); void authenticate(false); });
    emailLink.addEventListener('click',() => { void authenticate(true); });
    const signOut = document.querySelector('#sign-out');
    const ageSignOut = document.getElementById('age-check-sign-out');
    async function signOutAccount() {
      signOut.disabled = ageSignOut.disabled = true;
      try {
        const {error} = await client.auth.signOut({scope:'local'});
        if (error) throw error;
        status.textContent = '';
      } catch {
        status.textContent = 'Could not sign out. Try again.';
      } finally {
        signOut.disabled = ageSignOut.disabled = false;
      }
    }
    signOut.addEventListener('click',signOutAccount);
    ageSignOut.addEventListener('click',signOutAccount);

    status.textContent = 'Loading account service…';
    async function syncAgeCheck(sessionUser,required,request) {
      try {
        const {available,proof} = await readAgeStatus();
        if (request!==sessionRevision) return;
        agePanel.hidden = !(required || available);
        ageStatus.textContent = ageReturn==='retry' ? ageRetryMessage : '';
        if (!proof) {
          if (available && sessionUser.user_metadata?.age_check_after_signup===true && !ageReturn && !startedAgeRedirect) {
            const redirectKey = 'hourclan:age-started:'+sessionUser.id;
            let previouslyStarted = false;
            try {
              previouslyStarted = sessionStorage.getItem(redirectKey)==='1';
              if (!previouslyStarted) sessionStorage.setItem(redirectKey,'1');
            } catch { /* The provider return still prevents loops if storage is unavailable. */ }
            if (!previouslyStarted) {
              startedAgeRedirect = true;
              ageStatus.textContent = 'Opening AgeVerif.';
              window.top.location.assign('/api/account/age-verification/start');
            }
          }
          return;
        }
        if (claimRequest===sessionUser.id) return;
        claimRequest = sessionUser.id;
        ageStatus.textContent = 'Saving your age verification.';
        const {error} = await client.rpc('claim_clan_age_verification',{proof});
        if (error || request!==sessionRevision) throw new Error('Unable to save verification');
        const refreshed = await client.auth.refreshSession();
        if (refreshed.error || !verifiedAge(refreshed.data.user)) throw new Error('Unable to refresh session');
      } catch {
        if (claimRequest===sessionUser.id) claimRequest = undefined;
        if (request===sessionRevision) ageStatus.textContent = 'Could not save verification. Refresh the page or verify your age again.';
      }
    }

    void observe({
      points,verifyMember:true,verificationPage:true,
      onReady(accountClient,refreshBalance) {
        client = accountClient;
        status.textContent = ageReturn==='retry' ? ageRetryMessage
          : ageReturn==='complete' ? 'Sign in to save your age verification.' : '';
        onReady?.(client,refreshBalance);
      },
      onSession(sessionUser,required) {
        const request = ++sessionRevision;
        const changed = user?.id !== sessionUser?.id;
        user = sessionUser;
        panel.hidden = Boolean(user);
        const pending = Boolean(user && !verifiedAge(user));
        agePanel.hidden = !pending || !required;
        profile.hidden = !user || (pending && required);
        name.textContent = user?.email ?? '';
        if (user) {
          title.textContent = 'Account';
          form.reset();
          if (changed) status.textContent = '';
          if (pending) void syncAgeCheck(user,required,request);
        } else if (changed) {
          setMode(false);
        }
        onSession?.(profile.hidden ? null : user);
      },
      onError() {
        status.textContent = 'Account service could not load. Refresh the page to try again.';
      }
    });
  }

  window.hourClanAccount = {connect,observe};
})();
