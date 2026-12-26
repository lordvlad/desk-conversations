import qrcode from 'qrcode-generator';

export type QrMatrix = { size: number; dark: (x: number, y: number) => boolean };

/** QR code (error correction M, auto version) for `text`; throws when it does not fit in the largest version. */
export function createQr(text: string, level: 'L' | 'M' | 'Q' = 'M'): QrMatrix {
  const qr = qrcode(0, level);
  qr.addData(text, 'Byte');
  qr.make();
  const size = qr.getModuleCount();
  return { size, dark: (x, y) => qr.isDark(y, x) };
}

/** SVG path (`M..h..v..h..z` per dark run) of the matrix with a 4-module quiet zone; use with `viewBox="0 0 size+8 size+8"`. */
export function qrSvgPath(m: QrMatrix, quiet = 4): { path: string; viewSize: number } {
  let d = '';
  for (let y = 0; y < m.size; y++) {
    let x = 0;
    while (x < m.size) {
      if (!m.dark(x, y)) {
        x++;
        continue;
      }
      const start = x;
      while (x < m.size && m.dark(x, y)) x++;
      d += `M${start + quiet} ${y + quiet}h${x - start}v1h${start - x}z`;
    }
  }
  return { path: d, viewSize: m.size + quiet * 2 };
}
