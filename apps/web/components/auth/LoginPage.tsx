'use client';
import React, { useState } from 'react';
import { AlertCircle, ArrowRight, CalendarDays, Eye, EyeOff, LockKeyhole, Moon, Radio, Sparkles, Sun, UserRound } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import styles from './LoginPage.module.css';

export const LoginPage: React.FC<{ darkMode: boolean; onToggleDarkMode: (origin?: { x: number; y: number }) => void }> = ({ darkMode, onToggleDarkMode }) => {
  const { login, settings } = useApp();
  const [domainId, setDomainId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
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
          <h2 id="login-heading">Welcome back<span>.</span></h2>
          <p className={styles.intro}>Your next great meeting starts here. Sign in to find and book your space.</p>
          {error && <div className={styles.error} role="alert"><AlertCircle size={18} aria-hidden="true" />{error}</div>}
          <form onSubmit={handleSubmit}>
            <label className={styles.label} htmlFor="domain-id">Login ID</label>
            <div className={styles.inputWrap}><UserRound size={19} aria-hidden="true" /><input id="domain-id" type="text" value={domainId} onChange={e => { setDomainId(e.target.value); setError(''); }} placeholder="Enter your login ID" autoComplete="username" /></div>
            <label className={styles.label} htmlFor="password">Password</label>
            <div className={styles.inputWrap}><LockKeyhole size={19} aria-hidden="true" /><input id="password" type={showPassword ? 'text' : 'password'} value={password} onChange={e => { setPassword(e.target.value); setError(''); }} placeholder="Enter your password" autoComplete="current-password" /><button className={styles.eye} type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(p => !p)}>{showPassword ? <EyeOff size={19} /> : <Eye size={19} />}</button></div>
            <button className={styles.submit} type="submit" disabled={loading}>{loading ? 'Signing in…' : 'Sign in'} <ArrowRight size={19} aria-hidden="true" /></button>
            <button className={styles.ldap} type="button" disabled title="LDAP sign-in is not available yet">Sign in with LDAP <span>COMING SOON</span></button>
          </form>
          <div className={styles.help}>Need a hand signing in? <strong>Contact your IT team</strong></div>
        </div>
        <footer className={styles.footer}><span>© {new Date().getFullYear()} {portalName}</span><span>MADE FOR THE WAY YOU WORK</span></footer>
      </section>
    </main>
  );
};
