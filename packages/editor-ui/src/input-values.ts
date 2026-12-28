export type HSV = [number, number, number];

export function toHSV(hex: string): HSV {
  const rgb = parseInt(hex.slice(1, 7), 16);
  const r = rgb >> 16, g = (rgb >> 8) & 255, b = rgb & 255;
  const v = Math.max(r, g, b), d = v - Math.min(r, g, b);
  const h = !d ? 0 : v === r ? (g-b)/d : v === g ? 2+(b-r)/d : 4+(r-g)/d;
  return [(h*60+360)%360, v ? d/v*100 : 0, v/255*100];
}

export function fromHSV([h,s,v]: HSV) {
  const channel = (offset: number) => {
    const k = (offset+h/60)%6;
    const intensity = v/100 * (1-s/100*Math.max(0, Math.min(k, 4-k, 1)));
    return Math.round(intensity*255).toString(16).padStart(2,'0');
  };
  return '#' + channel(5) + channel(3) + channel(1);
}

export function bounded(n: number, min = -Infinity, max = Infinity, integer = false) {
  return Math.max(min, Math.min(max, integer ? Math.round(n) : n));
}
