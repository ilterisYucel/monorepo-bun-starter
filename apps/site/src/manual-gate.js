/**
 * "Manual operation" gate (PMS and EMS). Commands given from the device / control screens stay locked until the
 * operator switches the block to manual. Switching on asks once in a pop-up; while a block is manual a reminder
 * chip stays in the status bar (chipHtml) and the block itself is marked MANUAL.
 * PMS Operations and ■ Stop are not gated.
 */
export const GATE_TITLE = 'Switch "Manual operation" on first';

export function createManualGate({ onChange = () => {}, esc = s => String(s) } = {}) {
  const on = new Map(), label = new Map();   // key → time switched on · key → text
  let dlg = null, pending = null;
  function ask(key) {
    if (!dlg) {
      dlg = document.createElement('dialog'); dlg.className = 'mg-dlg'; dlg.setAttribute('aria-labelledby', 'mgDlgT');
      dlg.innerHTML = `<form method="dialog"><h2 id="mgDlgT">Manual operation</h2><p id="mgDlgB"></p>
        <div class="mg-dlg-b"><button type="submit" value="no" class="btn">Cancel</button><button type="submit" value="yes" class="btn btn-warn" autofocus>Switch to manual</button></div></form>`;
      document.body.appendChild(dlg);
      dlg.addEventListener('close', () => { const k = pending; pending = null; if (k && dlg.returnValue === 'yes') { on.set(k, Date.now()); onChange(k, true, label.get(k) ?? k); } });
    }
    pending = key; dlg.returnValue = '';
    dlg.querySelector('#mgDlgB').innerHTML = `<b>${esc(label.get(key) ?? key)}</b> will leave automatic mode and come under user control.`;
    dlg.showModal();
  }
  return {
    /** Switch for one equipment block. key: unique id, what: name shown in the pop-up, the reminder and the event log. */
    html(key, what) {
      label.set(key, what);
      const s = on.has(key);
      return `<button type="button" class="mg-sw ${s ? 'on' : ''}" role="switch" aria-checked="${s}" data-mg="${key}" title="${s ? 'Manual – click to return to automatic mode' : 'Switch to manual operation'}"><i aria-hidden="true"></i><span>Manual operation</span></button>`;
    },
    on: key => on.has(key),
    active: () => [...on.keys()].map(k => ({ key: k, what: label.get(k) ?? k })),
    /** Reminder for the status bar: empty when nothing is manual. */
    chipHtml() {
      if (!on.size) return '';
      const list = [...on.keys()].map(k => label.get(k) ?? k);
      return `<span class="mg-chip" role="status" title="Under user control (automatic mode off):\n${esc(list.join('\n'))}"><i aria-hidden="true">!</i>Manual · ${list.length === 1 ? esc(list[0]) : `${list.length} blocks`}</span>`;
    },
    /** Click handler; returns true when the click belonged to a gate. */
    handle(T) {
      const cb = T.closest?.('[data-mg]'); if (!cb) return false;
      const k = cb.dataset.mg;
      if (on.has(k)) { on.delete(k); onChange(k, false, label.get(k) ?? k); } else ask(k);
      return true;
    },
  };
}
