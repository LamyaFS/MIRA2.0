// Renders a QR code as an SVG (dark modules on a white quiet zone, always
// black-on-white so phone cameras can read it in either theme). Built with
// React elements, never innerHTML.

import qrcode from 'qrcode-generator';
import { useMemo } from 'react';

const QUIET_ZONE = 4; // modules of white border, as the QR standard requires

interface Props {
  value: string;
  label: string;
  className?: string;
}

export function QrCode({ value, label, className }: Props) {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, 'M'); // smallest version that fits; medium error correction
    qr.addData(value, 'Byte');
    qr.make();
    const count = qr.getModuleCount();
    let d = '';
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.isDark(row, col)) d += `M${col + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`;
      }
    }
    return { size: count + QUIET_ZONE * 2, path: d };
  }, [value]);

  return (
    <svg className={className} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}
