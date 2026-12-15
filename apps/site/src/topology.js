/**
 * BESS MV station topology – GD-1 (project GDE-202030; drawings S-002 Site Layout / E-001 Single Line Diagram).
 * The mimic, the dispatcher and the interlocks are all driven from this object.
 * The same 9-container block is the template for every BESS MV station (src/projects.js renumbers the groups per station).
 * In the console this export is the ACTIVE station view: src/projects.js › activateTopology() copies the selected station into it.
 */
export const SITE_TOPOLOGY = {
  id: 'GDE-202030',
  name: 'GD-1',
  location: 'Polatlı, Ankara',
  powerMW: 30,
  energyMWh: 32.112,

  station: {
    name: 'MV STATION #1',
    rating: '36 kV · 630 A · 16 kA · SF6',
    busLabel: 'BUSBAR 34.5 kV · 630 A',
    nominalKV: 34.5,
    poiLabel: 'MV POI',
    poiCable: '2×(1×400/25) NA2XSY',
    /** kind: cb | lbs | vt. motor: motorised operating mechanism (remote control possible).
        es: earthing switch on the cable side; esMotor: earthing switch motorised. */
    cells: [
      { id: 'H01', label: 'Incomer', kind: 'cb', role: 'incomer', motor: true, es: true, esMotor: false, ct: '750/5 A · 5P10', ctPrimary: 750 },
      { id: 'H02', label: 'Aux disconnector', kind: 'lbs', role: 'aux', motor: false, auxTr: true },
      { id: 'H03', label: 'Metering', kind: 'vt', role: 'measurement', ct: '750/5 A · Cl 0.5 Fs5', vt: '36/√3 – 0.1/√3 kV · Cl 0.5 · 60 VA', ctPrimary: 750 },
      { id: 'H04', label: 'Feeder A CB', kind: 'cb', role: 'feeder', feeder: 'A', motor: true, es: true, esMotor: false, ct: '400/5 A · 5P10', ctPrimary: 400 },
      { id: 'H05', label: 'Feeder B CB', kind: 'cb', role: 'feeder', feeder: 'B', motor: true, es: true, esMotor: false, ct: '300/5 A · 5P10', ctPrimary: 300 },
    ],
  },

  /** Order inside `units` = electrical order along the feeder (first = closest to the station). */
  feeders: {
    A: { cell: 'H04', side: 'L', units: [1, 2, 3, 4, 5] },
    B: { cell: 'H05', side: 'R', units: [6, 7, 8, 9] },
  },

  /** One operational group = one DC block (container) + its 2 PCS + its transformer + its RMU (GD-PMS FL-02). */
  unit: {
    container: 'LGES 40 ft',
    containerMWh: 3.568,
    banks: ['A', 'B'],          // two galvanically separate DC systems: DC BUS#1 (A) and DC BUS#2 (B), each with its own Flex BSC and PCS
    busbars: 2,                 // 2 DC busbars per container, one per PCS
    bus: { ratingA: 2000, rackFuseA: 210, dcCB: 'SYW6GZ-4000', imd: 'Bender isoPV1685RTU' },   // BESS Technical Drawings E-001 · AUX list · rack fuse 210 A (Mert, 17.11.2026)
    racksPerBank: 8,            // 8 racks per busbar → 16 racks per container
    rackKWh: 223,               // LGES JF1 rack (GDE sizing: 1.8225 kWh cell basis) · 16 × 223 = 3.568 MWh
    cellsSeries: 408,           // 17 packs × 24S (JF1 pack 24S3P) → 408 cells in series · 1000–1500 V window
    /** Rack = 17 packs stacked on top of the BPU (BPU at the bottom, E-001 Detail-1) → 408S3P · 1313.8 V nominal · 1101.6–1489.2 V · 169.8 Ah · 223.07 kWh. */
    rack: { packs: 17, bpu: 'bottom', packKWh: 13.122, packV: [64.8, 87.6], cellsPerPack: 24 },
    /** LGES Grid JF1 1CP Pack EP077170PCB2 – Product Specification Rev AE (2026-03-10). */
    pack: {
      model: 'EP077170PCB2', name: 'Grid JF1 1CP Pack', config: '3P24S', series: 24, parallel: 3, cells: 72,
      cma: { count: 4, config: '3P6S', series: 6, parallel: 3, cells: 18 },          // 4 × 3P6S cell module assemblies (CMA)
      capAh: 169.8, vNom: 77.28, kWh: 13.122, vChgEnd: 87.6, vDisEnd: 64.8, iStd: 42.5, iEnd: 8.5, pMaxKW: 13.122, iPeak: 218.7,
      restAfterChgH: 2, restAfterDisH: 8, dielectricKV: 4.15, ip: 'IP20', cooling: 'Air (front fan)', opAmbC: [15, 30], recC: '23 ± 4',
      dimMM: { depth: 1357.4, width: 437, widthMtg: 475, height: 114.4 }, kg: 107, bms: 'Gen3 PBMS',
      parts: ['Fan', 'PBMS + communication port', '(+) terminal', '(−) terminal', 'Fuse', '4 × CMA 3P6S', '3 × inter busbar', 'Negative busbar', 'Sensing cable LD / RD', 'Thermistor assy (per CMA)'],
      cell: { name: 'JF1', capAh: [56.6, 59.5], vNom: 3.22, vRange: [2.5, 3.65], wh: 182.25, dimMM: [352, 101.7, 16.1], g: 1077, dcirMOhm: [1.261, 2.261], cycle: '80 % @ 4000 cycles (1.0CP, RT)' },
    },
    /** HVAC sections: every 2 HVAC serve 4 racks (S-001). Rack numbers are the container numbers 1–16 (BUS#1 = 1–8, BUS#2 = 9–16). */
    sections: [
      { id: 1, bank: 'A', racks: [1, 2, 3, 4], hvac: [1, 2] },
      { id: 2, bank: 'A', racks: [5, 6, 7, 8], hvac: [3, 4] },
      { id: 3, bank: 'B', racks: [9, 10, 11, 12], hvac: [5, 6] },
      { id: 4, bank: 'B', racks: [13, 14, 15, 16], hvac: [7, 8] },
    ],
    /** Module temperature sensor map per rack, from the LGES JF1 cycle test (TC1…TC18: 6 levels × 3 positions, bottom → top). */
    tcMap: { rows: 6, cols: 3 },
    hvac: { model: 'Envicool MC90HDNC1R', perContainer: 8, coolKW: 10.2, heatKW: 3, ratedKW: 4.1, heaterKW: 4, airflow: 2900, supply: '220 V 50 Hz', protocol: 'Modbus RTU · RS485 · 9600 8N2', coolSetC: 23, heatSetC: 18, sensC: 1.0,
      /** Room control (all 8 units synchronised – same command to every unit): keep the room inside 19–25 °C. */
      control: { mode: 'sync', coolStartC: 22.0, coolFullC: 24.0, coolStopC: 21.0, heatStartC: 20.5, heatFullC: 19.0, heatStopC: 21.5, cellCoolC: 24.0, minPct: 0.3 } },
    /**
     * Linear thermal model per container (two nodes per DC bus: battery mass Tb, container air Ta), all powers in kW, capacities in kJ/K:
     *   Cb·dTb/dt = Qgen − UAba·(Tb − Ta)
     *   Ca·dTa/dt = UAba·(Tb − Ta) + UAwall·(Tamb − Ta) + Qsolar + Qint − Qcool + Qheat
     *   Qgen = qGenMaxKW · (|P| / Pmax)^genExp      (60 kW at full power; exponent 2 = I²R, 1 = linear in power)
     * Battery mass 16 × 1954 kg (S-001) × cp 1.0 kJ/kgK; envelope UA 0.46 kW/K = total heating need 23 kW at ΔT 50 K and solar 1.84 kW (Calculation_BESS › Thermal Management).
     */
    thermal: { qGenMaxKW: 60, genExp: 2, cBattKJK: 16 * 1954 * 1.0, cAirKJK: 2500, uaBattAirKWK: 20, uaWallKWK: 0.46, solarKW: 1.84, intKW: 0.47, coolKW: 80, heatKW: 24, airflowKWK: 0.97 },
    /** Fire suppression: one Sigma XT extinguishant control panel per container + gas detectors + explosion vent panels. */
    fss: { panel: 'Sigma XT (K11031M2)', zones: ['Smoke detection', 'Heat detection', 'Gas detection (H₂)'], releaseDelayS: 30, detectors: 2, detector: 'Vigilex VIGI-DT1', h2AlarmLEL: 10, vents: 'Vigilex explosion vent panels' },
    /** Container auxiliary loads – GDESS Calculation_BESS_03.02.2026 › AUX Power Requirement (nominal, per container). */
    auxLoads: [
      { key: 'hvac', label: 'HVAC · 8 × MC90HDNC1R (220 VAC)', kVA: 32.8, peakKVA: 45.76, ups: false },
      { key: 'fans', label: 'Rack fans · 8 × SMPS 24 VDC', kVA: 4.70, ups: false },
      { key: 'rackCtl', label: 'Rack control · SMPS 24 VDC', kVA: 0.557, ups: true },
      { key: 'ctl', label: 'Control panel', kVA: 1.0, ups: true },
      { key: 'dccb', label: 'DC breakers · 2 × SYW6GZ-4000', kVA: 0.88, ups: true },
      { key: 'fss', label: 'Fire suppression system', kVA: 0.178, ups: true },
      { key: 'bsc', label: 'BSC IPC · network · IMD', kVA: 0.267, ups: true },
      { key: 'light', label: 'Lighting · 5 × 30 W LED', kVA: 0.15, ups: true },
    ],
    dcRangeV: [1000, 1500],
    pcsType: 'wattox',
    pcsPerUnit: 2,              // one PCS per DC bus
    pcsName: 'PCS 1725 kVA',
    pcsAcV: 690,
    pcsKVA: 1725,               // Wattox MPCS-1725-S (confirmed 07.10)
    pcsMaxMW: 1.725,
    trKVA: 3750,
    trRatio: '34.5/0.69 kV',
    trVector: 'Dy11y11',        // three-winding, one LV winding per PCS (E-001)
    lvLabel: '690 V',
    rmu: [
      { id: 'H01', label: 'Load-break switch (in)', kind: 'lbs', motor: false },
      { id: 'H02', label: 'Transformer CB', kind: 'cb', motor: true },
      { id: 'H03', label: 'Load-break switch (out)', kind: 'lbs', motor: false },
      { id: 'ES', label: 'Earthing switch (TR side)', kind: 'es', motor: false },
    ],
  },

  /** Auxiliary supply: AUX transformer fed from station cell H02 → LV AUX panel → container / station auxiliaries. */
  aux: { trKVA: 400, trRatio: '34.5/0.4 kV', trVector: 'Dyn11', lvV: 400, station: 'Station aux (protection, SCADA, RMU motors, lighting)' },

  /** Losses between PCS AC terminals and the POI meter (TR + MV cable), used by the POI closed loop. */
  poiEfficiency: 0.985,

  limits: {
    socMin: 3.5, socMax: 97,
    tempMin: 19, tempMax: 25,          // °C normal band; below = blue, above = red
    derateC: 28, derateReleaseC: 24,   // EMS limits that PCS to 50 %
    tripC: 32,                         // rack over-temperature → block trip (H02 opens)
    dTdtWarn: 2,                       // °C / 10 min
    dvWarn: 50,                        // mV cell deviation → calibration request
    sohInfo: 95,
    zeroPowerMW: 0.2,                  // FL-03 "power below threshold"
    calibrationIntervalDays: 30,       // FL-04 periodic
  },
};

/**
 * PCS variants of the unit. The template above is the Wattox unit (2 × 1725 kVA, one per DC bus).
 * 'pe-bci' = one Power Electronics Multi PCSK FP4390K2 + BCI per container with two DC inputs (PMS-02 §0.5).
 * The transformer of the PE unit is not confirmed yet (trTbc): the template rating (3750 kVA) is kept and marked.
 */
export const PCS_VARIANTS = {
  wattox: {},
  'pe-bci': {
    pcsType: 'pe-bci', pcsPerUnit: 1, pcsName: 'PE PCSK 4390 kVA + BCI',
    pcsKVA: 4390, pcsMaxMW: 4.39, pcsKVA50: 4075,            // 4390 kVA @40 °C, 4075 kVA @50 °C
    pcsDcV: [976, 1500], pcsModules: 4,
    trTbc: true, trVector: 'two-winding',                    // one LV winding for the single PCS
  },
};
/** Unit template with the ratings of the given PCS variant. */
export const unitFor = (unit, type) => ({ ...unit, ...(PCS_VARIANTS[type] ?? {}) });
/** PCS installed in one container, as text: "2 × PCS 1725 kVA" or "1 × PE PCSK 4390 kVA + BCI (2 DC inputs)". */
export const unitPcsText = U => `${U.pcsPerUnit} × ${U.pcsName}${U.pcsPerUnit === 1 ? ' (2 DC inputs)' : ''}`;
/** Display name of a PCS: device id for the single PE PCS, unit + bank letter for Wattox. */
export const pcsLabel = (U, n, bank) => (U.pcsPerUnit === 1 ? `PCS-${2 * n - 1}` : `PCS-${n}${bank ?? ''}`);
/** Transformer rating text; marked while the rating of the PE unit is not confirmed. */
export const trText = U => `${U.trKVA} kVA${U.trTbc ? ' (tbc)' : ''}`;

export function listUnits(topo = SITE_TOPOLOGY) {
  const out = [];
  for (const [f, fd] of Object.entries(topo.feeders)) fd.units.forEach((n, row) => out.push({ n, feeder: f, side: fd.side, row, last: row === fd.units.length - 1 }));
  return out.sort((a, b) => a.n - b.n);
}
