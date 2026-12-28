import { useEffect, useState } from 'react';
/** The pill that jumps to the section above. */
export const InfraPill = () => <button className="in-pill" onClick={() => { const el = document.getElementById('infra'); el?.scrollIntoView({ behavior: 'smooth', block: 'start' }); el?.focus({ preventScroll: true }); }}>Infrastructure ↓</button>;

/** Back to the top. It appears once the reader is past the first quarter of the page. Whatever scrolls is asked: the window, or the element that holds the page. */
export function TopPill() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const see = () => { const d = document.documentElement; setShown(d.scrollHeight > innerHeight * 1.2 && scrollY > d.scrollHeight / 4); };
    see(); addEventListener('scroll', see, { passive: true }); addEventListener('resize', see);
    return () => { removeEventListener('scroll', see); removeEventListener('resize', see); };
  }, []);
  return shown ? <button className="top-pill" onClick={() => { scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); document.getElementById('main')?.focus({ preventScroll: true }); }}><span aria-hidden="true">↑</span> Top</button> : null;
}
