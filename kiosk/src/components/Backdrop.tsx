// Soft decorative waves behind every screen.
export function Backdrop() {
  return (
    <svg className="backdrop" viewBox="0 0 1600 900" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 120 C 300 40 520 220 860 130 S 1400 20 1600 110 V0 H0 Z" fill="#dcedfb" opacity="0.7" />
      <path d="M0 70 C 360 160 640 10 980 90 S 1450 170 1600 60 V0 H0 Z" fill="#eaf4fd" opacity="0.9" />
      <path d="M0 640 C 260 560 560 720 900 650 S 1380 560 1600 640 V900 H0 Z" fill="#e3f0fc" opacity="0.8" />
      <path d="M0 760 C 340 690 700 830 1040 760 S 1450 700 1600 770 V900 H0 Z" fill="#d6eafb" opacity="0.7" />
      <path d="M980 300 C 1180 240 1380 360 1600 300 V420 C 1400 470 1200 360 980 420 Z" fill="#e8f3fd" opacity="0.6" />
    </svg>
  );
}
