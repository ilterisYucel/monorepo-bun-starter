// Power Electronics BCI AC Modbus yüzü (PCSMAP01FI Rev F §4: FC03 okuma ≤ 120, FC16 yazma ≤ 5).
// Adresler web sunucusu tablolarından; ölçekler SPEC SIMULATOR-PE-BCI §A-2 (varsayım, PE teyidi
// bekliyor — PE-SORULAR). Tek tablo: holding (FC03); FC04 de aynı veriyi döner (uyumlu profil).
//
// Ölçekler: % ×0.01 (INT16) · V ×1 · A ×1 (INT16, + deşarj) · kW / kVAr ×1 (INT16, + deşarj)
// · hücre V ×0.001 · sıcaklık ×0.1 °C (modül sıcaklıkları ×0.01) · enerji kWh UINT32.

import { s16, u16, u32words } from "../core/util";
import type { EventLog } from "../core/events";
import type { Realism } from "../core/profile";
import { BCI, type BciController } from "../models/bci";
import { INV_STATE } from "../models/pcs-pe";
import { simpleFace, internalRead } from "./face-base";
import { ModbusError, type DeviceFace } from "../modbus/lab-server";

const pct = (v: number): number => s16(v * 100);
const t10 = (v: number): number => s16(v * 10);

/** BESS n (k = n−1) için BCI kopya bloğu: 8037 + 1000·k … */
function bessWord(c: BciController, k: number, off: number): number | undefined {
  const b = c.bscs[k];
  if (!b) return undefined;
  const on = b.online;
  const racks = on.length > 0 ? on : b.racks;
  const st = racks.map((r) => r.stats());
  const max = (f: (x: (typeof st)[number]) => number): number => (st.length ? Math.max(...st.map(f)) : 0);
  const min = (f: (x: (typeof st)[number]) => number): number => (st.length ? Math.min(...st.map(f)) : 0);
  const avg = (f: (x: (typeof st)[number]) => number): number => (st.length ? st.reduce((s, x) => s + f(x), 0) / st.length : 0);
  const v = on.length > 0 ? b.busVoltage || b.dcVoltage() : 0;
  const iDis = -b.sectionCurrent; // + deşarj
  // Raf (string) blokları: 8200 + 1000·k + 40·(s−1)
  if (off >= 163 && off < 163 + 40 * 20) {
    const s = Math.floor((off - 163) / 40);
    const r = b.racks[s];
    if (!r) return 0;
    const rs = r.stats();
    switch ((off - 163) % 40) {
      case 0: return r.online ? 1 : 0;
      case 5: return u16(r.reportedSoc() * 100);
      case 7: return s16(r.online ? iDis / Math.max(1, on.length) : 0);
      case 8: return u16(r.online ? v : r.ocvSum());
      case 9: return t10(rs.tAvg);
      default: return 0;
    }
  }
  switch (off) {
    case 0: return on.length; // 8037 strings connected
    case 1: return b.state; // 8038 status (BSC 30036 durum kodu)
    case 6: return u16(c.bscSoc(b) * 100); // 8043
    case 8: return u16(avg((x) => x.vAvg) * 1000); // 8045
    case 9: return u16(max((x) => x.vMax) * 1000); // 8046
    case 10: return u16(min((x) => x.vMin) * 1000); // 8047
    case 15: return t10(avg((x) => x.tAvg)); // 8052
    case 16: return t10(max((x) => x.tMax)); // 8053
    case 17: return t10(min((x) => x.tMin)); // 8054
    case 22: return u16(v); // 8059
    case 23: return s16(iDis); // 8060
    case 24: return s16((iDis * v) / 1000); // 8061
    case 25: return u16(c.busMaxCurrentA(k, "charge")); // 8062
    case 26: return u16(c.busMaxCurrentA(k, "discharge")); // 8063
    case 47: return t10(avg((x) => x.tAvg)); // 8084
    default: return 0;
  }
}

/** Modül n (0..3) bloğu: 3897 + 43·n. */
function moduleWord(c: BciController, n: number, off: number): number {
  const inv = c.inv;
  const share = 1 / inv.moduleCount();
  const vLL = Math.max(1, inv.grid.vLL);
  const iPh = (inv.apparentKva() * 1000 * share) / (Math.sqrt(3) * vLL);
  const vDc = Math.max(...inv.busVoltage, 0);
  const iDc = inv.busCurrentA.reduce((s, x) => s + x, 0) * share;
  switch (off) {
    case 0: return inv.energized() ? INV_STATE.ON : inv.state === INV_STATE.FAULT ? INV_STATE.FAULT : INV_STATE.OFF;
    case 1: case 2: case 3: return u16(iPh);
    case 4: return s16(iDc);
    case 5: return u16(vDc / 2);
    case 6: return u16(vDc / 2);
    case 7: return u16(vDc);
    case 8: return s16(inv.pAc * share);
    case 9: return s16(inv.qAc * share);
    case 13: return s16(inv.ambientC);
    case 14: case 15: case 16: case 17: case 18: case 19: case 20: case 21: case 22: case 23:
      return s16((inv.moduleT[n] ?? 0) * 100);
    default: return 0;
  }
}

export function bciFace(c: BciController, realism: () => Realism, events: EventLog): DeviceFace {
  const inv = c.inv;
  const word = (_t: "holding" | "input", a: number): number | undefined => {
    if (!internalRead.active) c.touch();
    // BESS kopya blokları (n = 1..4): 8037 + 1000·(n−1)
    if (a >= 8037 && a < 8037 + 4000) {
      const k = Math.floor((a - 8037) / 1000);
      return bessWord(c, k, (a - 8037) % 1000);
    }
    // Modüller 3897 + 43·n (n = 0..3)
    if (a >= 3897 && a < 3897 + 43 * inv.moduleCount()) return moduleWord(c, Math.floor((a - 3897) / 43), (a - 3897) % 43);
    // Bara ölçümleri 3123 + 5·(m−1): P, I, BESS V, bara V
    if (a >= 3123 && a < 3123 + 5 * c.cfg.busbars) {
      const m = Math.floor((a - 3123) / 5);
      const b = c.bscs[m]!;
      switch ((a - 3123) % 5) {
        case 0: return s16(-inv.pBusDc[m]!); // + deşarj
        case 1: return s16(inv.busCurrentA[m]!);
        case 2: return u16(b.online.length > 0 ? b.busVoltage || b.dcVoltage() : 0);
        case 3: return u16(inv.busVoltage[m]!);
        default: return 0;
      }
    }
    // BESS satırları 419–423 + 100·k (k = 0 → BESS 1) ve 463 + 100·k (Overview tablosu) — comms
    for (let k = 0; k < c.cfg.busbars; k++) {
      const base = BCI.BESS_BASE + 100 * k;
      if (a === base + 4 || a === 463 + 100 * k) return c.bessComms(k) ? 1 : 0;
      if (a >= base && a <= base + 2) return c.reg(a);
    }
    if (a >= BCI.P_REF_BUS_OUT && a < BCI.P_REF_BUS_OUT + 4) return pct(c.busRefPct[a - BCI.P_REF_BUS_OUT] ?? 0);
    if (a >= BCI.BUS_MAX_CHG_I && a < BCI.BUS_MAX_CHG_I + 4) return u16(c.busMaxCurrentA(a - BCI.BUS_MAX_CHG_I, "charge"));
    if (a >= BCI.BUS_MAX_DIS_I && a < BCI.BUS_MAX_DIS_I + 4) return u16(c.busMaxCurrentA(a - BCI.BUS_MAX_DIS_I, "discharge"));
    const vLL = inv.energized() || inv.grid.present ? inv.grid.vLL : 0;
    const iPh = inv.energized() ? (inv.apparentKva() * 1000) / (Math.sqrt(3) * Math.max(1, inv.grid.vLL)) : 0;
    switch (a) {
      case BCI.SCADA_COMMS: return c.scadaCommsFailed() ? 1 : 0;
      case BCI.STATION_SOC: return u16(c.stationSoc() * 100);
      case BCI.LOCAL_CONTROL: return c.reg(a);
      case BCI.INV_COMMS: return inv.commLost ? 1 : 0;
      case BCI.P_AV_CHG: return u16(c.availablePct("charge") * 100);
      case BCI.P_AV_DIS: return u16(c.availablePct("discharge") * 100);
      case BCI.E_AV_CHG: return u32words(Math.round(c.availableEnergyKwh("charge")))[0];
      case BCI.E_AV_CHG + 1: return u32words(Math.round(c.availableEnergyKwh("charge")))[1];
      case BCI.E_AV_DIS: return u32words(Math.round(c.availableEnergyKwh("discharge")))[0];
      case BCI.E_AV_DIS + 1: return u32words(Math.round(c.availableEnergyKwh("discharge")))[1];
      case BCI.INV_FAULT: return inv.fault;
      case BCI.INV_WARN: return inv.warning;
      case BCI.INV_STATUS: return inv.state;
      case 3005: return inv.startConditionsMet() ? 1 : 0;
      case 3006: return inv.startCond.v ? 1 : 0;
      case 3007: return inv.startCond.f ? 1 : 0;
      case 3008: return inv.startCond.vdc ? 1 : 0;
      case 3010: return inv.startCond.p ? 1 : 0;
      case 3011: return 1;
      case 3012: return 1; // invertör tipi — SIM-ONLY (PCSK)
      case 3017: return inv.modulesOn();
      case 3104: return t10(inv.ambientC);
      case 3153: case 3154: case 3155: return u16(vLL);
      case 3156: case 3157: case 3158: return u16(iPh);
      case 3159: return s16(inv.pAc);
      case 3160: return s16(inv.qAc);
      case 3161: return u16(inv.apparentKva());
      case 3162: return u16((inv.grid.present ? inv.grid.hz : 0) * 100); // SIM-ONLY: şebeke frekansı
      default:
        return c.hasReg(a) ? c.reg(a) : undefined;
    }
  };
  return simpleFace({
    word,
    strictAddress: () => realism().fcStrict,
    writeWord: (addr, value, fc) => {
      if (fc === 6) events.compatWarn(c.cfg.id, "fc06", "SCADA FC06 ile yazıyor", "BCI kılavuzu yalnız FC16 tanımlar (§4.1)");
      return c.write(addr, value);
    },
    onRequest: () => {
      if (!internalRead.active) c.touch();
    },
  });
}

/** FC16 tek çerçevede en çok 5 register (PCSMAP01FI §4.3) — gercek profilde 0x03. */
export function bciWriteLimitGuard(face: DeviceFace, realism: () => Realism): DeviceFace {
  return {
    readWords: (t, a, n) => {
      if (n > 120 && realism().fcStrict) throw new ModbusError(3);
      return face.readWords(t, a, n);
    },
    readBits: (t, a, n) => face.readBits(t, a, n),
    writeWords: (a, v, fc) => {
      if (v.length > 5 && realism().rejectInvalidValues) throw new ModbusError(3);
      return face.writeWords(a, v, fc);
    },
    writeBits: (a, v, fc) => face.writeBits(a, v, fc),
  };
}
