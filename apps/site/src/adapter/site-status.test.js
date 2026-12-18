import { describe, expect, it } from "vitest";
import { SITE_STATUS, siteStatus } from "./site-status.js";

const bank = (id, over = {}) => ({
  id,
  bscState: 3,
  bscStateText: "Normal",
  online: 8,
  tmax: 23,
  tmin: 20,
  ...over,
});

const pcs = (id, state = "stby") => ({ id, state, pMW: 0 });

const unit = (n = 1, over = {}) => ({
  n,
  feeder: "A",
  rmu: { H01: "closed", H02: "closed", H03: "closed", es: false },
  banks: [bank("A"), bank("B")],
  pcs: [pcs("A"), pcs("B")],
  ...over,
});

const healthyDerived = {
  ready: true,
  axes: { bscOnline: true, pcsReady: true, tempOk: true },
  tMaxC: 23,
  tMinC: 20,
};

describe("siteStatus — site durum makinesi", () => {
  it("hazır istasyon → Ready", () => {
    const out = siteStatus({
      derived: healthyDerived,
      faults: [],
      units: [unit(1)],
      containerStatus: { "container-1": "connected" },
      expectedContainers: ["container-1"],
    });
    expect(out).toEqual({ status: SITE_STATUS.READY, reasons: [] });
  });

  it("aktif alarm varsa Ready olsa bile Fault", () => {
    const out = siteStatus({
      derived: healthyDerived,
      faults: [{ id: "x", state: "active", title: "BSC Fault" }],
      units: [unit(1)],
      containerStatus: { "container-1": "connected" },
      expectedContainers: ["container-1"],
    });
    expect(out.status).toBe(SITE_STATUS.FAULT);
    expect(out.reasons).toContain("BSC Fault");
  });

  it("sıcaklık band dışı → Fault + anlaşılır sebep", () => {
    const out = siteStatus({
      derived: {
        ready: false,
        axes: { bscOnline: true, pcsReady: true, tempOk: false },
        tMaxC: 44.8,
        tMinC: 40.6,
      },
      faults: [],
      units: [unit(1)],
      containerStatus: { "container-1": "connected" },
      expectedContainers: ["container-1"],
    });
    expect(out.status).toBe(SITE_STATUS.FAULT);
    expect(out.reasons[0]).toContain("Cell temperature out of band");
    expect(out.reasons[0]).toContain("44.8");
  });

  it("bağlı konteynerde eksik BSC bankı → Fault (stale offline BSC)", () => {
    const out = siteStatus({
      derived: {
        ready: false,
        axes: { bscOnline: false, pcsReady: true, tempOk: true },
      },
      faults: [],
      units: [unit(4, { banks: [bank("A")] })],
      containerStatus: { "container-4": "connected" },
      expectedContainers: ["container-4"],
    });
    expect(out.status).toBe(SITE_STATUS.FAULT);
    expect(out.reasons).toContain("BESS#4 BSC B telemetry missing");
  });

  it("BSC başlamamış (NotInit) → Not ready", () => {
    const out = siteStatus({
      derived: {
        ready: false,
        axes: { bscOnline: false, pcsReady: true, tempOk: true },
      },
      faults: [],
      units: [
        unit(1, {
          banks: [bank("A", { bscState: 1, bscStateText: "NotInit", online: 0 }), bank("B", { bscState: 1, bscStateText: "NotInit", online: 0 })],
        }),
      ],
      containerStatus: { "container-1": "connected" },
      expectedContainers: ["container-1"],
    });
    expect(out.status).toBe(SITE_STATUS.NOT_READY);
    expect(out.reasons).toContain("BESS#1 BSC A NotInit");
  });

  it("BSC Normal ama kontaktörler açık (online=0) → Not ready", () => {
    const out = siteStatus({
      derived: { ready: false, axes: { bscOnline: false, pcsReady: true, tempOk: true } },
      units: [unit(1, { banks: [bank("A", { online: 0 }), bank("B")] })],
      containerStatus: { "container-1": "connected" },
      expectedContainers: ["container-1"],
    });
    expect(out.status).toBe(SITE_STATUS.NOT_READY);
    expect(out.reasons).toContain("BESS#1 BSC A contactors open");
  });

  it("PCS fault → Fault; PCS off → Not ready", () => {
    const fault = siteStatus({
      derived: { ready: false, axes: { bscOnline: true, pcsReady: false, tempOk: true } },
      units: [unit(1, { pcs: [pcs("A", "fault"), pcs("B")] })],
      containerStatus: { "container-1": "connected" },
      expectedContainers: ["container-1"],
    });
    expect(fault.status).toBe(SITE_STATUS.FAULT);
    expect(fault.reasons).toContain("PCS fault");

    const off = siteStatus({
      derived: { ready: false, axes: { bscOnline: true, pcsReady: true, tempOk: true } },
      units: [unit(1, { pcs: [pcs("A", "off"), pcs("B")] })],
      containerStatus: { "container-1": "connected" },
      expectedContainers: ["container-1"],
    });
    expect(off.status).toBe(SITE_STATUS.NOT_READY);
    expect(off.reasons).toContain("BESS#1 PCS off");
  });

  it("MV fideri açık → Not ready", () => {
    const out = siteStatus({
      derived: healthyDerived,
      units: [unit(1, { rmu: { H01: "open", es: false } })],
      containerStatus: { "container-1": "connected" },
      expectedContainers: ["container-1"],
    });
    expect(out.status).toBe(SITE_STATUS.NOT_READY);
    expect(out.reasons).toContain("BESS#1 MV feeder open");
  });

  it("konteyner bağlantısı yok → No data + veri kesintisi sebebi", () => {
    const out = siteStatus({
      derived: healthyDerived,
      units: [],
      containerStatus: { "container-1": "disconnected" },
      expectedContainers: ["container-1"],
    });
    expect(out.status).toBe(SITE_STATUS.NO_DATA);
    expect(out.reasons).toContain("container-1 connection lost");
    expect(out.reasons).toContain("No telemetry from containers");
  });

  it("derived yok ve telemetri yok → No data (unknown/undefined YOK)", () => {
    const out = siteStatus({
      derived: undefined,
      faults: [],
      units: [],
      containerStatus: {},
      expectedContainers: [],
    });
    expect(out.status).toBe(SITE_STATUS.NO_DATA);
    expect(out.reasons).toContain("Station status not received yet");
    expect(JSON.stringify(out)).not.toMatch(/unknown|undefined/);
  });

  it("veri var ama zorunlu eksen eksik (tempOk undefined) → No data", () => {
    const out = siteStatus({
      derived: {
        ready: false,
        axes: { bscOnline: true, pcsReady: true, tempOk: undefined },
      },
      units: [unit(1)],
      containerStatus: { "container-1": "connected" },
      expectedContainers: ["container-1"],
    });
    expect(out.status).toBe(SITE_STATUS.NO_DATA);
    expect(out.reasons).toContain("Temperature telemetry missing");
  });

  it("tüm geçerli durumlar dört etiketten biri (unknown asla yok)", () => {
    const labels = new Set(Object.values(SITE_STATUS));
    expect(labels.has("unknown")).toBe(false);
    expect([...labels].sort()).toEqual(["Fault", "No data", "Not ready", "Ready"]);
  });
});
