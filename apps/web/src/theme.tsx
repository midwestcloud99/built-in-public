// Light or dark. The system's setting decides until the button is pressed; pressing back to what the system says forgets the choice.
import { useEffect, useState } from 'react';

const KEY = 'platform.theme', system = () => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
const saved = () => { try { const v = localStorage.getItem(KEY); return v === 'dark' || v === 'light' ? v : null; } catch { return null; } };
const apply = (t: string | null) => { if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; };
apply(saved());

export function ThemeToggle() {
  const [now, setNow] = useState(() => saved() ?? system());
  useEffect(() => { const m = matchMedia('(prefers-color-scheme: dark)'), on = () => { if (!saved()) setNow(system()); }; m.addEventListener('change', on); return () => m.removeEventListener('change', on); }, []);
  const flip = () => { const next = now === 'dark' ? 'light' : 'dark', keep = next === system() ? null : next; try { if (keep) localStorage.setItem(KEY, keep); else localStorage.removeItem(KEY); } catch { /* private mode: the choice lasts for this visit */ } apply(keep); setNow(next); };
  return <button className="theme-toggle" onClick={flip} aria-label={now === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} title={now === 'dark' ? 'Light mode' : 'Dark mode'}>
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{now === 'dark'
      ? <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>
      : <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />}</svg></button>;
}
