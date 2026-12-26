import { useEffect, useId, useRef, useState } from 'react';

const languages = [
  { value: 'en', label: 'English' },
  { value: 'ko', label: '한국어' },
];

export default function LanguageSwitcher({ language, onChange, label }) {
  const [isOpen, setIsOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const optionRefs = useRef([]);
  const selected = languages.find((option) => option.value === language);

  useEffect(() => {
    if (!isOpen) return;

    optionRefs.current[languages.findIndex((option) => option.value === language)]?.focus();

    function closeOutside(event) {
      if (!rootRef.current?.contains(event.target)) setIsOpen(false);
    }

    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [isOpen, language]);

  function handleKeyDown(event) {
    if (event.key === 'Escape' && isOpen) {
      event.preventDefault();
      setIsOpen(false);
      triggerRef.current?.focus();
      return;
    }

    if (event.key === 'Tab' && isOpen) {
      setIsOpen(false);
      // Let the browser move from the trigger to the next or previous control.
      triggerRef.current?.focus();
      return;
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        return;
      }
      const current = optionRefs.current.indexOf(document.activeElement);
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      optionRefs.current[(current + direction + languages.length) % languages.length]?.focus();
    } else if (isOpen && (event.key === 'Home' || event.key === 'End')) {
      event.preventDefault();
      optionRefs.current[event.key === 'Home' ? 0 : languages.length - 1]?.focus();
    }
  }

  return (
    <div
      className="language-switcher"
      ref={rootRef}
      onKeyDown={handleKeyDown}
      onBlur={(event) => {
        // WebKit can report no focus target before a click inside the menu.
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          setIsOpen(false);
        }
      }}
    >
      <button
        className="language-switcher__trigger"
        type="button"
        ref={triggerRef}
        aria-label={`${label}: ${selected.label}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        onClick={() => setIsOpen((open) => !open)}
      >
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <ellipse cx="12" cy="12" rx="4" ry="9" />
          <path d="M3 12h18" />
        </svg>
        <span lang={language}>{selected.label}</span>
        <svg className="language-switcher__chevron" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="m4 6 4 4 4-4" />
        </svg>
      </button>
      {isOpen && (
        <div className="language-switcher__menu" id={menuId} role="menu" aria-label={label}>
          {languages.map((option, index) => (
            <button
              className="language-switcher__option"
              type="button"
              role="menuitemradio"
              aria-checked={language === option.value}
              lang={option.value}
              tabIndex={-1}
              key={option.value}
              ref={(element) => { optionRefs.current[index] = element; }}
              onClick={() => {
                onChange(option.value);
                setIsOpen(false);
                triggerRef.current?.focus();
              }}
            >
              <span>{option.label}</span>
              {language === option.value && (
                <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <path d="m3 8 3 3 7-7" />
                </svg>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
