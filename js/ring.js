import { T } from './theme.js';
// Flat circle with an open ring (gap at the bottom) showing min, max and where the present value sits.
const GAP = 100, SWEEP = 360 - GAP, START = -SWEEP / 2;
const pt = (a, r, c = 60) => [c + r * Math.sin(a * Math.PI / 180), c - r * Math.cos(a * Math.PI / 180)];
function arc(a0, a1, r) {
  const [x0, y0] = pt(a0, r), [x1, y1] = pt(a1, r);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/**
 * ring({ value, unit, cur, min, max, minLabel, maxLabel, fill, accent, track, size, label, dir })
 * cur/min/max are numbers for positioning; value/minLabel/maxLabel are display strings.
 */
export function ring(o) {
  const th = T();
  const { value = '–', unit = '', cur, min, max, minLabel = min, maxLabel = max, fill = th.cobalt, accent = th.sky,
    track = th.line, halo = th.tint, size = 92, label = '', dir = null, light = false, labelColor } = o;
  let f = 0;
  if (cur != null && min != null && max != null) f = max > min ? Math.max(0, Math.min(1, (cur - min) / (max - min))) : 0.5;
  const aEnd = START + SWEEP * f;
  const [dx, dy] = pt(aEnd, 52);
  const small = String(value).length > 3 ? 22 : 28;
  const lc = labelColor || (light ? 'rgba(255,255,255,.75)' : '#6b7690');
  const arrow = dir != null ? `<g transform="rotate(${dir + 180} 60 60)"><path d="M60 24 l4 7 h-8 z" fill="rgba(255,255,255,.9)"/></g>` : '';
  return `<svg class="ring" viewBox="0 0 120 124" width="${size}" height="${size * 124 / 120}" aria-label="${label} ${value}${unit}">
    <circle cx="60" cy="60" r="47" fill="${halo}"/>
    <path d="${arc(START, START + SWEEP, 52)}" fill="none" stroke="${track}" stroke-width="5" stroke-linecap="round"/>
    ${f > 0.001 ? `<path d="${arc(START, aEnd, 52)}" fill="none" stroke="${accent}" stroke-width="5" stroke-linecap="round"/>` : ''}
    <circle cx="${dx.toFixed(2)}" cy="${dy.toFixed(2)}" r="5.2" fill="#fff" stroke="${accent}" stroke-width="2.6"/>
    <circle cx="60" cy="60" r="40" fill="${fill}"/>
    ${arrow}
    <text x="60" y="${unit && String(unit).length > 2 ? 63 : 67}" text-anchor="middle" font-family="Outfit, system-ui, sans-serif" font-size="${small}" font-weight="500" fill="#fff">${value}<tspan font-size="${String(unit).length > 2 ? 0 : 14}" font-weight="300" dy="${String(unit).length > 2 ? 0 : -8}">${String(unit).length > 2 ? '' : unit}</tspan></text>
    ${String(unit).length > 2 ? `<text x="60" y="80" text-anchor="middle" font-family="Outfit, system-ui, sans-serif" font-size="11" font-weight="300" fill="rgba(255,255,255,.85)">${unit}</text>` : ''}
    <text x="16" y="121" text-anchor="middle" font-family="Outfit, system-ui, sans-serif" font-size="11" fill="${lc}">${minLabel ?? ''}</text>
    <text x="104" y="121" text-anchor="middle" font-family="Outfit, system-ui, sans-serif" font-size="11" fill="${lc}">${maxLabel ?? ''}</text>
  </svg>`;
}
