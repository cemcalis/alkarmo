import { useState } from 'preact/hooks';
import { Icon } from './icons.jsx';

export function initializeTheme() {
  let theme = 'light';
  try { theme = localStorage.getItem('fts-theme') || 'light'; } catch {}
  document.documentElement.dataset.theme = theme;
  return theme;
}

export function ThemeToggle() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || 'light');
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('fts-theme', next); } catch {}
    setTheme(next);
  };
  return <button type="button" class="icon-btn theme-toggle" onClick={toggle} aria-label={theme === 'dark' ? 'Açık temaya geç' : 'Koyu temaya geç'} title={theme === 'dark' ? 'Açık tema' : 'Koyu tema'}><Icon name={theme === 'dark' ? 'sun' : 'eye'} /></button>;
}
