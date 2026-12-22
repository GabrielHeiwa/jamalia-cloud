/** Marca do Jamalia Cloud: três camadas, uma por servidor, com a de cima ligada. */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="3" width="18" height="5" rx="1.5" fill="var(--accent)" />
      <rect x="3" y="9.5" width="18" height="5" rx="1.5" fill="var(--accent)" opacity="0.55" />
      <rect x="3" y="16" width="18" height="5" rx="1.5" fill="var(--accent)" opacity="0.25" />
      <circle cx="17.5" cy="5.5" r="1.2" fill="oklch(1 0 0)" />
    </svg>
  );
}
