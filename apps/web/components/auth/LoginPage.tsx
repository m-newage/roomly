'use client';
import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, CalendarDays, Eye, EyeOff, LockKeyhole, Moon, Radio, Sparkles, Sun, UserRound } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { authApi } from '../../services/api';
import styles from './LoginPage.module.css';

// What the user is told for each ?auth_error=<code> the API (or the app, on a 401) sends back.
const AUTH_MESSAGES: Record<string, string> = {
  cancelled: 'Microsoft sign-in was cancelled. You were not signed in.',
  denied: 'Your Microsoft account is not approved for Roomly yet. Ask your administrator or IT team to give you access.',
  expired: 'That sign-in attempt expired or was already used. Please try again.',
  failed: 'Microsoft sign-in could not be completed. Please try again, or contact IT if it keeps happening.',
  unavailable: 'Microsoft sign-in is not available right now. Please contact IT.',
  session_expired: 'Your session has expired. Please sign in again.',
};

const MicrosoftMark = () => (
  <svg width="19" height="19" viewBox="0 0 23 23" aria-hidden="true"><path fill="#f25022" d="M1 1h10v10H1z" /><path fill="#7fba00" d="M12 1h10v10H12z" /><path fill="#00a4ef" d="M1 12h10v10H1z" /><path fill="#ffb900" d="M12 12h10v10H12z" /></svg>
);

export const LoginPage: React.FC<{ darkMode: boolean; onToggleDarkMode: (origin?: { x: number; y: number }) => void }> = ({ darkMode, onToggleDarkMode }) => {
  const { login, settings } = useApp();
  const [domainId, setDomainId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  // 'signin' | 'forgot' (ask for a link) | 'reset' (arrived from the e-mailed link)
  const [mode, setMode] = useState<'signin' | 'forgot' | 'reset'>('signin');
  const [resetToken, setResetToken] = useState('');
  const [confirm, setConfirm] = useState('');
  const [notice, setNotice] = useState('');
  const [providers, setProviders] = useState<{ microsoft: boolean; password: boolean } | null>(null);
  useEffect(() => {
    authApi.providers().then(setProviders).catch(() => setProviders(null));
    const code = new URLSearchParams(window.location.search).get('auth_error');
    if (code) {
      setError(AUTH_MESSAGES[code] || AUTH_MESSAGES.failed);
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);
  const passwordEnabled = providers ? providers.password : true;
  const signInWithMicrosoft = () => {
    // A full-page navigation: the API redirects to Microsoft and the callback comes back through /api.
    window.location.assign(`/api/auth/microsoft/login?next=${encodeURIComponent(window.location.pathname)}`);
  };
  useEffect(() => {
    // The token is in the URL fragment, which browsers never send to servers or in Referer headers.
    const token = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('reset');
    if (token) { setResetToken(token); setMode('reset'); window.history.replaceState(null, '', window.location.pathname + window.location.search); }
  }, []);
  const goTo = (m: 'signin' | 'forgot' | 'reset') => { setMode(m); setError(''); setNotice(''); setPassword(''); setConfirm(''); };
  const leaveReset = () => setResetToken('');
  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault(); setError('');
    if (!domainId.trim()) { setError('Enter your login ID or e-mail address'); return; }
    setLoading(true);
    try {
      await authApi.forgotPassword(domainId.trim());
      setNotice('If that account exists and has an e-mail address, a link to reset the password is on its way. It expires in 1 hour.');
    } catch (err: any) { setError(err?.message || 'Unable to send the link. Please try again.'); }
    finally { setLoading(false); }
  };
  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault(); setError('');
    if (password.length < 8) { setError('Password must be at least 8 characters'); return; }
    if (password !== confirm) { setError('The passwords do not match'); return; }
    setLoading(true);
    try {
      await authApi.resetPassword(resetToken, password);
      leaveReset(); goTo('signin');
      setNotice('Password updated. Sign in with your new password.');
    } catch (err: any) { setError(err?.message || 'Unable to reset the password. Please try again.'); }
    finally { setLoading(false); }
  };
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!domainId.trim()) { setError('Login ID is required'); return; }
    if (!password) { setError('Password is required'); return; }
    setLoading(true);
    setTimeout(async () => {
      try { const result = await login(domainId.trim(), password); if (result) setError(result); }
      catch { setError('Unable to sign in. Please try again.'); }
      finally { setLoading(false); }
    }, 400);
  };
  const portalName = settings.portalName || 'Roomly';
  return (
    <main className={styles.page}>
      <section className={styles.story} aria-label="About Roomly">
        <div className={styles.storyTop}><span className={styles.storyMark}><img src="/roomly-mark.svg" alt="" width={38} height={38} /></span><span>ROOMLY <i> / </i> SPACE TO CONNECT</span></div>
        <div className={styles.storyContent}>
          <span className={styles.eyebrow}><span /> A BETTER WAY TO MEET</span>
          <h1>Make room for <em>great ideas.</em></h1>
          <p>From quick catch-ups to big ideas, the right space is always within reach.</p>
          <div className={styles.features}>
            <div><CalendarDays size={19} aria-hidden="true" /><span>Easy booking</span></div>
            <div><Radio size={19} aria-hidden="true" /><span>Live availability</span></div>
            <div><Sparkles size={19} aria-hidden="true" /><span>Smarter spaces</span></div>
          </div>
        </div>
        <div className={styles.storyFooter}><span>BETTER SPACES. BETTER WORK.</span></div>
      </section>
      <section className={styles.signin} aria-labelledby="login-heading">
        <div className={styles.signinHeader}>
          <div className={styles.brand}><span className={styles.brandMark}><img src="/roomly-mark.svg" alt="" width={46} height={46} /></span><span className={styles.brandName}>{portalName}<small>YOUR SPACE TO CONNECT</small></span></div>
          <button className={styles.themeToggle} type="button" onClick={e => { const r = e.currentTarget.getBoundingClientRect(); onToggleDarkMode({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); }} aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'} title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}>
            {darkMode ? <Sun size={19} aria-hidden="true" /> : <Moon size={19} aria-hidden="true" />}
          </button>
        </div>
        <div className={styles.formWrap}>
          <h2 id="login-heading">{mode === 'signin' ? <>Welcome back<span>.</span></> : mode === 'forgot' ? <>Forgot password<span>?</span></> : <>Choose a password<span>.</span></>}</h2>
          <p className={styles.intro}>{mode === 'signin' ? 'Your next great meeting starts here. Sign in to find and book your space.' : mode === 'forgot' ? 'Enter your login ID or e-mail address and we will e-mail you a link to set a new password.' : 'Pick a new password for your account. It must be at least 8 characters.'}</p>
          {error && <div className={styles.error} role="alert"><AlertCircle size={18} aria-hidden="true" />{error}</div>}
          {notice && <div className={styles.notice} role="status"><CheckCircle2 size={18} aria-hidden="true" />{notice}</div>}
          {mode === 'forgot' && (
            <form onSubmit={handleForgot}>
              <label className={styles.label} htmlFor="forgot-id">Login ID or e-mail</label>
              <div className={styles.inputWrap}><UserRound size={19} aria-hidden="true" /><input id="forgot-id" type="text" value={domainId} onChange={e => { setDomainId(e.target.value); setError(''); }} placeholder="Enter your login ID or e-mail" autoComplete="username" /></div>
              <button className={styles.submit} type="submit" disabled={loading}>{loading ? 'Sending…' : 'Send reset link'} <ArrowRight size={19} aria-hidden="true" /></button>
              <button className={styles.linkBtn} type="button" onClick={() => goTo('signin')}><ArrowLeft size={15} aria-hidden="true" /> Back to sign in</button>
            </form>
          )}
          {mode === 'reset' && (
            <form onSubmit={handleReset}>
              <label className={styles.label} htmlFor="new-password">New password</label>
              <div className={styles.inputWrap}><LockKeyhole size={19} aria-hidden="true" /><input id="new-password" type={showPassword ? 'text' : 'password'} value={password} onChange={e => { setPassword(e.target.value); setError(''); }} placeholder="At least 8 characters" autoComplete="new-password" /><button className={styles.eye} type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(p => !p)}>{showPassword ? <EyeOff size={19} /> : <Eye size={19} />}</button></div>
              <label className={styles.label} htmlFor="confirm-password">Confirm password</label>
              <div className={styles.inputWrap}><LockKeyhole size={19} aria-hidden="true" /><input id="confirm-password" type={showPassword ? 'text' : 'password'} value={confirm} onChange={e => { setConfirm(e.target.value); setError(''); }} placeholder="Repeat the password" autoComplete="new-password" /></div>
              <button className={styles.submit} type="submit" disabled={loading}>{loading ? 'Saving…' : 'Set password'} <ArrowRight size={19} aria-hidden="true" /></button>
              <button className={styles.linkBtn} type="button" onClick={() => { leaveReset(); goTo('signin'); }}><ArrowLeft size={15} aria-hidden="true" /> Back to sign in</button>
            </form>
          )}
          {mode === 'signin' && (providers === null || providers.microsoft) && (
            <button className={styles.submit} type="button" onClick={signInWithMicrosoft} style={passwordEnabled ? { marginBottom: 20 } : undefined}>
              <MicrosoftMark /> Sign in with Microsoft
            </button>
          )}
          {mode === 'signin' && passwordEnabled && <form onSubmit={handleSubmit}>
            <label className={styles.label} htmlFor="domain-id">Login ID</label>
            <div className={styles.inputWrap}><UserRound size={19} aria-hidden="true" /><input id="domain-id" type="text" value={domainId} onChange={e => { setDomainId(e.target.value); setError(''); }} placeholder="Enter your login ID" autoComplete="username" /></div>
            <label className={styles.label} htmlFor="password">Password</label>
            <div className={styles.inputWrap}><LockKeyhole size={19} aria-hidden="true" /><input id="password" type={showPassword ? 'text' : 'password'} value={password} onChange={e => { setPassword(e.target.value); setError(''); }} placeholder="Enter your password" autoComplete="current-password" /><button className={styles.eye} type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(p => !p)}>{showPassword ? <EyeOff size={19} /> : <Eye size={19} />}</button></div>
            <button className={styles.submit} type="submit" disabled={loading}>{loading ? 'Signing in…' : 'Sign in'} <ArrowRight size={19} aria-hidden="true" /></button>
            <button className={styles.linkBtn} type="button" onClick={() => goTo('forgot')}>Forgot password?</button>
            <button className={styles.ldap} type="button" disabled title="LDAP sign-in is not available yet">Sign in with LDAP <span>COMING SOON</span></button>
          </form>}
          <div className={styles.help}>Need a hand signing in? <strong>Contact your IT team</strong></div>
        </div>
        <footer className={styles.footer}><span>© {new Date().getFullYear()} {portalName}</span><span>MADE FOR THE WAY YOU WORK</span></footer>
      </section>
    </main>
  );
};
