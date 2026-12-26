import { useEffect, useState } from 'react';
import { translations } from './shared/translations.js';
import LanguageSwitcher from './shared/LanguageSwitcher.jsx';
import StartPage from './shared/home/StartPage.jsx';

export default function App() {
  const [language, setLanguage] = useState(() => {
    try {
      return localStorage.getItem('oneclick-language') === 'ko' ? 'ko' : 'en';
    } catch {
      return 'en';
    }
  });
  const copy = translations[language];

  useEffect(() => {
    document.documentElement.lang = language;
    try {
      localStorage.setItem('oneclick-language', language);
    } catch {
      // Language switching still works when browser storage is unavailable.
    }
  }, [language]);

  return (
    <>
      <header className="site-header">
        <div className="container site-header__inner">
          <span className="brand">
            ONECLICK
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="currentColor"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M2.5 1 14 8.5l-4.3.7 1.8 4.2-2.2 1-1.8-4.2-2.6 3L2.5 1Z" />
            </svg>
          </span>
          <LanguageSwitcher language={language} onChange={setLanguage} label={copy.language} />
        </div>
      </header>
      <StartPage copy={copy} />
    </>
  );
}
