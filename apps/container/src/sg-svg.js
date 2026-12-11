/**
 * Small switchgear pictures (IEC style) for the MV cell / RMU dialogs and device pages.
 * Live conductors dark, dead dashed grey, earthed purple. Breaker: × on the fixed contact; closed = blade in line.
 */
const blade = (x, y1, y2, closed, kind = 'cb') => {
  let h = `<line class="sg-c" x1="${x}" y1="${y1 - 8}" x2="${x}" y2="${y1}"/><line class="sg-c" x1="${x}" y1="${y2}" x2="${x}" y2="${y2 + 8}"/>`;
  // open: blade swung well out (≈ 40°) with a visible gap to the fixed contact (open circle)
  h += closed ? `<line class="sg-bl" x1="${x}" y1="${y2}" x2="${x}" y2="${y1}"/>` : `<line class="sg-bl open" x1="${x}" y1="${y2}" x2="${x + (y2 - y1) * 0.62}" y2="${y1 + 6}"/><circle class="sg-gap" cx="${x}" cy="${y1}" r="3.2"/>`;
  if (kind === 'cb') h += `<path class="sg-mk" d="M${x - 5} ${y1 - 5}l10 10M${x + 5} ${y1 - 5}l-10 10"/>`;
  if (kind === 'lbs') h += `<circle class="sg-mk2" cx="${x}" cy="${y1}" r="3"/>`;
  return h + `<circle class="sg-piv" cx="${x}" cy="${y2}" r="2.4"/>`;
};
/** Earthing switch from point (x, y) to a ground at x + dx (dx < 0 → left, dx > 0 → right). */
const earth = (x, y, closed, dx) => {
  const g = x + dx, d = Math.sign(dx), p = g - d * 6;   // open: blade parked downwards at the earth side, clear gap to the line contact
  return `<line class="sg-c ${closed ? 'earthed' : ''}" x1="${g}" y1="${y}" x2="${p}" y2="${y}"/>
  ${closed ? `<line class="sg-bl earthed" x1="${p}" y1="${y}" x2="${x}" y2="${y}"/>` : `<line class="sg-c es-fix" x1="${x}" y1="${y}" x2="${x + d * 7}" y2="${y}"/><circle class="sg-gap es" cx="${x + d * 9}" cy="${y}" r="2.6"/><line class="sg-bl es-open" x1="${p}" y1="${y}" x2="${p - d * 10}" y2="${y + 15}"/>`}
  <line class="sg-c ${closed ? 'earthed' : ''}" x1="${g}" y1="${y}" x2="${g}" y2="${y + 16}"/><path class="sg-gnd ${closed ? 'earthed' : ''}" d="M${g - 10} ${y + 16}h20M${g - 6} ${y + 21}h12M${g - 2} ${y + 26}h4"/>`;
};

/** One MV cell: busbar → breaker → CT → earthing switch → cable. */
export function cellSvg({ id, label, cb, es, i = 0, busLive = true, ctLabel = '', downLabel = '' }) {
  const closed = cb === 'closed', down = busLive && closed, X = 120;
  const cls = on => (on ? 'sg-c live' : 'sg-c dead');
  return `<svg class="sg" viewBox="0 0 300 250" role="img" aria-label="${id} switchgear state">
    <line class="${cls(busLive)} sg-bus" x1="20" y1="24" x2="280" y2="24"/><text x="22" y="16" class="sg-t">36 kV busbar</text>
    <line class="${cls(busLive)}" x1="${X}" y1="24" x2="${X}" y2="64"/>
    <g class="sg-sw ${closed ? 'closed' : 'open'}">${blade(X, 72, 112, closed, 'cb')}</g>
    <text x="${X + 34}" y="88" class="sg-b">${id} CB</text><text x="${X + 34}" y="104" class="sg-s ${closed ? 'ok' : 'warn'}">${closed ? 'CLOSED' : 'OPEN'}</text>
    <line class="${cls(down)}" x1="${X}" y1="120" x2="${X}" y2="232"/>
    <circle class="sg-ct" cx="${X}" cy="142" r="8"/><circle class="sg-ct" cx="${X}" cy="152" r="8"/><text x="${X + 18}" y="152" class="sg-s">CT ${ctLabel} · ${Math.round(i)} A</text>
    ${earth(X, 186, es, -40)}
    <text x="${X - 50}" y="178" class="sg-s ${es ? 'maint' : ''}" text-anchor="end">ES ${es ? 'CLOSED' : 'open'}</text>
    <path class="sg-cab" d="M${X - 6} 226h12l-6 10z"/><text x="${X + 14}" y="236" class="sg-s">${downLabel || label}${down ? ' · live' : ' · dead'}</text>
  </svg>`;
}

/** Loop-in / loop-out RMU: H01, H03 load-break switches on the ring, H02 breaker to the transformer, earthing switch on H02. */
export function rmuSvg({ n, rmu, ringLive = true }) {
  const h1 = rmu.H01 === 'closed', h3 = rmu.H03 === 'closed', h2 = rmu.H02 === 'closed', es = !!rmu.es;
  const bus = ringLive && (h1 || h3), trLive = bus && h2;
  const cls = on => (on ? 'sg-c live' : 'sg-c dead');
  const col = (x, closed, kind, name, lab) => `<line class="${cls(ringLive)}" x1="${x}" y1="230" x2="${x}" y2="190"/><g class="sg-sw ${closed ? 'closed' : 'open'}">${blade(x, 140, 180, closed, kind)}</g>
    <line class="${cls(bus)}" x1="${x}" y1="132" x2="${x}" y2="70"/><text x="${x + 12}" y="160" class="sg-b">${name}</text><text x="${x + 12}" y="174" class="sg-s ${closed ? 'ok' : 'warn'}">${closed ? 'CLOSED' : 'OPEN'}</text><text x="${x}" y="246" class="sg-s" text-anchor="middle">${lab}</text>`;
  return `<svg class="sg" viewBox="0 0 360 260" role="img" aria-label="BESS#${n} RMU state">
    <line class="${cls(bus)} sg-bus" x1="40" y1="70" x2="320" y2="70"/><text x="42" y="62" class="sg-t">RMU busbar · BESS#${n}</text>
    ${col(60, h1, 'lbs', 'H01', 'ring in')}${col(300, h3, 'lbs', 'H03', 'ring out')}
    <line class="${cls(bus)}" x1="180" y1="70" x2="180" y2="96"/><g class="sg-sw ${h2 ? 'closed' : 'open'}">${blade(180, 104, 144, h2, 'cb')}</g>
    <text x="210" y="122" class="sg-b">H02 CB</text><text x="210" y="136" class="sg-s ${h2 ? 'ok' : 'warn'}">${h2 ? 'CLOSED' : 'OPEN'}</text>
    <line class="${cls(trLive)}" x1="180" y1="152" x2="180" y2="200"/>${earth(180, 176, es, 44)}
    <circle class="sg-tr ${trLive ? 'live' : ''}" cx="180" cy="208" r="9"/><circle class="sg-tr ${trLive ? 'live' : ''}" cx="173" cy="222" r="8"/><circle class="sg-tr ${trLive ? 'live' : ''}" cx="187" cy="222" r="8"/><text x="200" y="214" class="sg-s">TR Dy11y11</text><text x="200" y="228" class="sg-s">→ 2 PCS · ${trLive ? 'live' : 'dead'}</text>
    <text x="234" y="174" class="sg-s ${es ? 'maint' : ''}">ES ${es ? 'CLOSED' : 'open'}</text>
  </svg>`;
}
