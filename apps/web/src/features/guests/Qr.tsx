import { useMemo } from 'react';
import { createQr, qrSvgPath } from '@dc/rtc';

/** QR code as inline SVG (always dark-on-white with a quiet zone: scanners need the contrast in every theme). */
export function Qr({ text, label, size = 256 }: { text: string; label: string; size?: number }) {
  const { path, viewSize } = useMemo(() => qrSvgPath(createQr(text)), [text]);
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${viewSize} ${viewSize}`}
      shapeRendering="crispEdges"
      className="dc-qr"
    >
      <rect width={viewSize} height={viewSize} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}
