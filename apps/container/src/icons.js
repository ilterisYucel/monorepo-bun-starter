/**
 * Line icons for KPI tiles and maneuver buttons (24×24, stroke = currentColor).
 *   el.innerHTML = icon('bolt');
 *   el.innerHTML = icon('battery', { level: 0.62 });   // dynamic fill level 0…1
 */
const P = {
  bolt: '<path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2Z"/>',
  chg: '<path d="M12 3v11"/><path d="m7.5 9.5 4.5 4.5 4.5-4.5"/><rect x="4" y="17" width="16" height="4" rx="1"/>',
  dis: '<path d="M12 14V3"/><path d="m7.5 7.5 4.5-4.5 4.5 4.5"/><rect x="4" y="17" width="16" height="4" rx="1"/>',
  fullChg: '<rect x="2.5" y="7" width="17" height="10" rx="2"/><path d="M21.5 10.5v3"/><path d="M6 12h9"/><path d="m12 9 3 3-3 3"/>',
  fullDis: '<rect x="2.5" y="7" width="17" height="10" rx="2"/><path d="M21.5 10.5v3"/><path d="M15 12H6"/><path d="m9 9-3 3 3 3"/>',
  rest: '<path d="M6 2.5h12M6 21.5h12"/><path d="M7.5 2.5c0 5 9 5.5 9 9.5s-9 4.5-9 9.5"/><path d="M16.5 2.5c0 5-9 5.5-9 9.5s9 4.5 9 9.5"/>',
  stby: '<circle cx="12" cy="12" r="9"/><path d="M10 9v6M14 9v6"/>',
  calib: '<path d="M20 12a8 8 0 0 1-14.2 5"/><path d="M4 12a8 8 0 0 1 14.2-5"/><path d="M18.5 3v4.2h-4.2"/><path d="M5.5 21v-4.2h4.2"/><path d="M12 8.5v3.5l2 1.5"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  health: '<rect x="2.5" y="7" width="17" height="10" rx="2"/><path d="M21.5 10.5v3"/><path d="M5 12h3l1.5-2.5 2.5 5 1.5-2.5H17"/>',
  thermo: '<path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a4 4 0 1 1-4 0Z"/><path d="M12 9v7.5"/>',
  units: '<rect x="3" y="3" width="5" height="5" rx="1"/><rect x="9.5" y="3" width="5" height="5" rx="1"/><rect x="16" y="3" width="5" height="5" rx="1"/><rect x="3" y="9.5" width="5" height="5" rx="1"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><rect x="16" y="9.5" width="5" height="5" rx="1"/><rect x="3" y="16" width="5" height="5" rx="1"/><rect x="9.5" y="16" width="5" height="5" rx="1"/><rect x="16" y="16" width="5" height="5" rx="1" stroke-dasharray="2 2"/>',
  bell: '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 8.5 3 8.5H3S6 15 6 8"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  grid: '<path d="M2 12c2.5-7 5.5-7 8 0s5.5 7 8 0 2.5-3 4-3"/>',
  meter: '<circle cx="12" cy="13" r="8"/><path d="M12 13l4-4"/><path d="M8 3h8"/>',
  breaker: '<rect x="7" y="7" width="10" height="10" rx="1"/><path d="M12 2v5M12 17v5"/>',
  earth: '<path d="M12 3v9"/><path d="M5 12h14M8 16h8M10.5 20h3"/>',
  ct: '<circle cx="12" cy="12" r="6"/><path d="M2 12h20"/>',
  power: '<path d="M12 3v9"/><path d="M6.3 6.5a8 8 0 1 0 11.4 0"/>',
  wrench: '<path d="M14.5 6.5a4 4 0 0 0 5 5L21 13l-8 8-3-3 8-8-1.5-1.5a4 4 0 0 0-5-5L14 6Z" transform="translate(-1 -1)"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/>',
  check: '<path d="m5 12 4.5 4.5L19 7"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10.5V4a1.5 1.5 0 0 1 3 0v6.5M14 10.5V5.5a1.5 1.5 0 0 1 3 0V13c0 4-2.5 7-6 7s-5.5-2-7-5l-1-2a1.5 1.5 0 0 1 2.6-1.5L8 13"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
};

export function icon(name, opt = {}) {
  let body = P[name] || '';
  if (name === 'battery') {
    const lv = Math.max(0, Math.min(1, opt.level ?? 0));
    body = `<rect x="2.5" y="7" width="17" height="10" rx="2"/><path d="M21.5 10.5v3"/><rect x="4.5" y="9" width="${(13 * lv).toFixed(2)}" height="6" rx="0.8" fill="currentColor" stroke="none"/>`;
  }
  return `<svg class="ico" viewBox="0 0 24 24" width="${opt.size ?? 22}" height="${opt.size ?? 22}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
