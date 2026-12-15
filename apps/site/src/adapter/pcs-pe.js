// Power Electronics PCSK 4390 + BCI — canlı telemetriden PCS UI parçası
// (SPEC SIMULATOR-PE-BCI K-2/K-5). Konteyner başına TEK PCS, iki DC girişi
// (bara 1 ← BSC-1, bara 2 ← BSC-2). Wattox `buildPcs` şekliyle uyumlu alanlar
// + PE'ye özgü `kind/bus/inv/bci` alanları. Değer yoksa undefined (K3).

/** BCI 3003 invertör durum kodları (PCSMAP01FI Rev F). */
export const PE_INV_STATE_TEXT = {
  0: "Power up",
  1: "Init",
  2: "Off",
  3: "Precharge DC",
  4: "DC ready",
  5: "Pre-on",
  9: "Ready",
  10: "Wait",
  12: "On",
  13: "Stop",
  17: "Fault",
};

/** BCI 3000 arıza kodları — F56 kılavuzdan, diğerleri SIM-ONLY (SPEC A-3). */
export const PE_FAULT_TEXT = {
  11: "F11 overload",
  21: "F21 DC voltage out of range",
  31: "F31 grid lost (anti-islanding)",
  40: "F40 insulation",
  56: "F56 emergency stop",
};

const val = (rows, name) => rows?.find?.((r) => r?.name === name)?.value;
const num = (rows, name) => {
  const v = val(rows, name);
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
};
const sum = (...xs) => (xs.every((x) => x === undefined) ? undefined : xs.reduce((a, x) => a + (x ?? 0), 0));

/** Sorgu — satırlar PE BCI cihazına mı ait? (3003 "Inverter Status" + "Start System"). */
export function isPeRows(rows) {
  return num(rows, "Inverter Status") !== undefined && val(rows, "Start System") !== undefined;
}

/**
 * Sorgu — PE PCS'in UI durumu.
 * Durum: 17 → fault; 12/9 ON/Ready → P'ye göre chg/dis/stby; 10 Wait / 3–5 → stby;
 * 2/13/0/1 → stop. Güç işareti Wattox ile aynı: pMW + = deşarj (3159 + = veriş).
 */
export function buildPePcs(rows) {
  if (!rows?.length) return null;
  const inv = num(rows, "Inverter Status");
  const p = num(rows, "Grid Active Power");
  const on = inv === 12 || inv === 9;
  const state =
    inv === 17 ? "fault" : on ? (p !== undefined && p < -1 ? "chg" : p !== undefined && p > 1 ? "dis" : "stby") : inv === 10 || (inv >= 3 && inv <= 5) ? "stby" : inv === undefined ? undefined : "stop";
  const stateText = state === "chg" ? "Charging" : state === "dis" ? "Discharging" : inv !== undefined ? PE_INV_STATE_TEXT[inv] ?? `State ${inv}` : undefined;
  const bus = [1, 2].map((m) => ({
    m,
    pKw: num(rows, `Busbar ${m} Power`),
    iA: num(rows, `Busbar ${m} Current`),
    vBus: num(rows, `Busbar ${m} Voltage`),
    vBess: num(rows, `Busbar ${m} BESS Voltage`),
    pRefPct: num(rows, `Power Reference Busbar ${m}`),
    strings: num(rows, `BESS ${m} Strings Connected`),
    bessStatus: num(rows, `BESS ${m} Status`),
    soc: num(rows, `BESS ${m} SoC`),
    vCellMax: num(rows, `BESS ${m} Max Cell Voltage`),
    vCellMin: num(rows, `BESS ${m} Min Cell Voltage`),
    tCellMax: num(rows, `BESS ${m} Max Cell Temperature`),
    tCellMin: num(rows, `BESS ${m} Min Cell Temperature`),
    chgLimitA: num(rows, `BESS ${m} Charge Current Limit`),
    disLimitA: num(rows, `BESS ${m} Discharge Current Limit`),
    comms: num(rows, `BESS ${m} Comms`),
    enable: num(rows, `BESS ${m} Enable`),
    vBat: num(rows, `BESS ${m} Voltage`),
    iBat: num(rows, `BESS ${m} Current`),
    pBat: num(rows, `BESS ${m} Power`),
    pRefSetPct: num(rows, `P Ref Busbar ${m}`),
    chgSetA: num(rows, `BESS ${m} Charge Current Limit Setting`),
    disSetA: num(rows, `BESS ${m} Discharge Current Limit Setting`),
    chgMaxA: num(rows, `Busbar ${m} Max Charge Current`),
    disMaxA: num(rows, `Busbar ${m} Max Discharge Current`),
  }));
  const modules = [1, 2, 3, 4].map((n) => ({ n, status: num(rows, `Module ${n} Status`), tMax: num(rows, `Module ${n} Max Temperature`) }));
  const modT = modules.map((x) => x.tMax).filter((x) => x !== undefined);
  const pDc = sum(bus[0].pKw, bus[1].pKw);
  const fault = num(rows, "Inverter Fault");
  return {
    kind: "pe-bci",
    model: "PE Freemaq Multi PCSK FP4390K2 + BCI AC",
    ratedKva: 4390,
    operationStatus: inv,
    state,
    stateText,
    gridActivePower: p,
    pMW: p !== undefined ? p / 1000 : undefined,
    q: num(rows, "Grid Reactive Power") !== undefined ? num(rows, "Grid Reactive Power") / 1000 : undefined,
    sKva: num(rows, "Grid Apparent Power"),
    vac: num(rows, "Grid Voltage RS"),
    vst: num(rows, "Grid Voltage ST"),
    vtr: num(rows, "Grid Voltage TR"),
    iac: [num(rows, "Grid Current I1"), num(rows, "Grid Current I2"), num(rows, "Grid Current I3")],
    hz: num(rows, "Grid Frequency"),
    dcVoltage: bus[0].vBus,
    dcCurrent: sum(bus[0].iA, bus[1].iA),
    pDcKw: pDc,
    eff: p !== undefined && pDc !== undefined && Math.abs(pDc) > 1 ? (p > 0 ? p / pDc : pDc / p) : undefined,
    igbt: modT.length ? modT : [undefined],
    igbtC: modT.length ? Math.max(...modT) : undefined,
    ambientC: num(rows, "Admission Temperature"),
    acBreaker: inv === undefined ? undefined : on || inv === 5 ? "closed" : "open",
    estop: num(rows, "Emergency Stop"),
    fault,
    faultText: fault ? PE_FAULT_TEXT[fault] ?? `Fault ${fault}` : undefined,
    warning: num(rows, "Inverter Warning"),
    limited: false,
    bus,
    modules,
    modulesOn: num(rows, "Modules ON"),
    bci: {
      startSystem: num(rows, "Start System"),
      scadaEnabled: num(rows, "Enable SCADA Comms"),
      scadaCommsFailed: num(rows, "SCADA Comms Failed"),
      invCommsFailed: num(rows, "Inverter Comms Failed"),
      pRefPct: num(rows, "P Ref"),
      setpointKw: num(rows, "Active Power Setpoint"),
      qRefKvar: num(rows, "Reactive Power Setpoint"),
      multiP: num(rows, "Use Multi P Mode"),
      stationSoc: num(rows, "Station SoC"),
      pAvChgPct: num(rows, "P Available Charge"),
      pAvDisPct: num(rows, "P Available Discharge"),
      eAvChgKwh: num(rows, "E Available Charge"),
      eAvDisKwh: num(rows, "E Available Discharge"),
      startDelayS: num(rows, "Inverter Start Delay"),
      stopDelayMin: num(rows, "Battery Stop Delay"),
      scadaTimeoutS: num(rows, "SCADA Connection Timeout"),
      manual: num(rows, "Manual Mode"),
      localWord: num(rows, "Local Control Word"),
      idleMode: num(rows, "Idle Mode"),
      idleLimitH: num(rows, "Idle Time Limit"),
      invIdle: num(rows, "Inverter Idle"),
      pLimitPct: num(rows, "P Power Limit"),
      sLimitPct: num(rows, "S Power Limit"),
      chgSafetyPct: num(rows, "Charge Current Safety"),
      disSafetyPct: num(rows, "Discharge Current Safety"),
      pMaxChgKw: num(rows, "Max Charging Power"),
      pMaxDisKw: num(rows, "Max Discharging Power"),
      slopeOn: num(rows, "Enable Slope Ramp"),
      rampUp: num(rows, "Ramp Rate Up"),
      rampDown: num(rows, "Ramp Rate Down"),
      startAll: num(rows, "Start Conditions All"),
      startVdc: num(rows, "Start Condition Vdc"),
    },
  };
}
