'use client';
import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, CalendarDays, Eye, EyeOff, LockKeyhole, Moon, Radio, Sparkles, Sun, UserRound } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { authApi } from '../../services/api';
import styles from './LoginPage.module.css';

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
          {mode === 'signin' && <form onSubmit={handleSubmit}>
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
