// Colour themes, picked in Settings: Sky blue (default), Teal (the first look) and Green.
// The theme is set on <html> as CSS variables before anything is drawn. JavaScript that draws
// coloured rings, map dots and routes reads the same colours from here.
const KEY = 'wx.settings.v1';

export const THEMES = {
  sky: {
    name: 'Sky blue', meta: '#4a84ee',
    cobalt: '#3b74e0', sky: '#5b9bff', deep: '#2f63c8', mid: '#5a8eef', tint: '#e4edfe',
    panel: 'radial-gradient(130% 90% at 100% 0%, rgba(255,255,255,.22), rgba(255,255,255,0) 55%), linear-gradient(160deg, #4a84ee 0%, #6a9ff7 55%, #8cb8fb 100%)',
    grey: '#edf2fc', grey2: '#f5f8fe', line: '#dbe4f4', tlline: '#cdd9f0', layerbg: 'rgba(36,74,150,.55)',
    light: '#d3e4ff', shades: ['#2f63c8', '#3b74e0', '#5a8eef', '#3b74e0'], route: '#2f6fe4', swatch: ['#4a84ee', '#8cb8fb']
  },
  teal: {
    name: 'Teal', meta: '#0f4f58',
    cobalt: '#0f4f58', sky: '#2f9c9f', deep: '#0c4049', mid: '#1f6f76', tint: '#e2efef',
    panel: 'radial-gradient(130% 90% at 100% 0%, rgba(255,255,255,.16), rgba(255,255,255,0) 55%), linear-gradient(160deg, #0f4f58 0%, #1b6870 55%, #3d9396 100%)',
    grey: '#edf3f3', grey2: '#f5f8f8', line: '#dce6e6', tlline: '#cddcdc', layerbg: 'rgba(10,55,60,.6)',
    light: '#a8e3df', shades: ['#0c4049', '#0f4f58', '#1f6f76', '#0f4f58'], route: '#1f9ea3', swatch: ['#0f4f58', '#3d9396']
  },
  green: {
    name: 'Green', meta: '#1e6a46',
    cobalt: '#1e6a46', sky: '#38a165', deep: '#175638', mid: '#2c8455', tint: '#e2f1e7',
    panel: 'radial-gradient(130% 90% at 100% 0%, rgba(255,255,255,.18), rgba(255,255,255,0) 55%), linear-gradient(160deg, #1e6a46 0%, #2f8758 55%, #5cab76 100%)',
    grey: '#eef5f0', grey2: '#f6faf7', line: '#d8e8dd', tlline: '#c9dfd0', layerbg: 'rgba(20,70,45,.6)',
    light: '#b7e8c8', shades: ['#175638', '#1e6a46', '#2c8455', '#1e6a46'], route: '#2a9a5c', swatch: ['#1e6a46', '#5cab76']
  }
};

export function themeKey() {
  try { const k = JSON.parse(localStorage.getItem(KEY))?.theme; return THEMES[k] ? k : 'sky'; } catch { return 'sky'; }
}
export const T = () => THEMES[themeKey()];

export function applyTheme() {
  const t = T(), r = document.documentElement.style;
  const vars = { cobalt: t.cobalt, sky: t.sky, deep: t.deep, mid: t.mid, tint: t.tint, panel: t.panel, grey: t.grey, grey2: t.grey2, line: t.line, tlline: t.tlline, layerbg: t.layerbg, light: t.light, tab: t.meta };
  for (const [k, v] of Object.entries(vars)) r.setProperty('--' + k, v);
  document.documentElement.dataset.theme = themeKey();
  const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = t.meta;
}
