const icons = {
  monitor: (
    <>
      <rect x="2" y="3.5" width="20" height="14" rx="2" />
      <path d="M12 17.5v3M7 21h10" />
    </>
  ),
  shield: <path d="M12 2 3.5 5v6c0 5 3.5 9 8.5 11 5-2 8.5-6 8.5-11V5ZM8 12l2.5 2.5L16 9" />,
  keyboard: (
    <>
      <rect x="1.5" y="5" width="21" height="14" rx="2.5" />
      <path d="M5.7 9h.1m4 0h.1m4 0h.1m4 0h.1M5.7 12h.1m4 0h.1m4 0h.1m4 0h.1M8 15h8" />
    </>
  ),
  lock: <><rect x="4" y="10" width="16" height="12" rx="2" /><path d="M7 10V7a5 5 0 0 1 10 0v3m-5 5v2" /></>,
  clock: <><circle cx="12" cy="12" r="9.5" /><path d="M12 6.5V12l3.5 2" /></>,
  arrow: <path d="M3 12h17m-7-7 7 7-7 7" />,
  back: <path d="M21 12H4m7-7-7 7 7 7" />,
  retry: <path d="M21 4v6h-6m6 0a9 9 0 1 0-2 8" />,
  stop: <rect x="5" y="5" width="14" height="14" rx="2.75" />,
  error: <><circle cx="12" cy="12" r="9.5" /><path d="M12 7v6m0 4h.01" /></>,
};

export default function Icon({ name, size = 18, strokeWidth = 1.65, className }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {icons[name]}
    </svg>
  );
}
