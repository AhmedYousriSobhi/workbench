// Overview (screen 1) as data: what needs attention, one card per node, one chip per service. Pure, so `node --test` covers it.
// Honesty rule: a load bar only where a counter backs it (the GPU exporter's utilisation); everything else is words.

import { servicesCount } from './servicecount.js';

const STATE_TEXT = { ok: '✓', warn: '▲', fault: '✗', down: '⏻', unknown: '?' };

// governor status (or null), cluster snapshot (or null), the governor's level names -> [{kind: bad|warn, icon, text, node?}]
/** The config lab on the cluster (governor status `lab`), as the strip chip's text, or null when the cluster is plain (issue 553). */
export function labChipText(lab) {
  return lab && lab.name ? `Lab ${lab.name} applied${lab.side ? ` (${lab.side})` : ''}` : null;
}
export function attentionItems(gov, cl, levelNames) {
  const items = [];
  if (!gov) items.push({ kind: 'bad', icon: '✗', text: 'The governor is not reachable, so memory is not being protected.' });
  else {
    if (gov.level >= 2) { const l = Math.min(gov.level, 5); items.push({ kind: 'bad', icon: '✗', text: `Memory pressure is at level L${l}: ${levelNames[l].toLowerCase()}.` }); }
    if (labChipText(gov.lab)) items.push({ kind: 'warn', icon: '▲', text: `${labChipText(gov.lab)}: this is not the plain cluster, its settings are the lab's. Undo with: benchctl remove lab ${gov.lab.name}` });
    (gov.violations || []).slice(0, 5).forEach(v => items.push({ kind: 'warn', icon: '▲', text: 'Security finding: ' + (typeof v === 'string' ? v : JSON.stringify(v)) }));
  }
  if (cl) {
    const { down, stackDown } = servicesCount(cl.services);
    if (stackDown) items.push({ kind: 'warn', icon: '▲', text: 'The simulation stack is not running. Start it with ./scripts/benchctl start' });
    else {
      down.forEach(k => items.push({ kind: 'bad', icon: '✗', text: `Service ${k} is not answering.` }));
      cl.nodes.filter(n => n.state !== 'ok').forEach(n => items.push({ kind: n.state === 'fault' ? 'bad' : 'warn', icon: n.state === 'fault' ? '✗' : '▲', text: `${n.name}: ${n.label}`, node: n.name }));
      (cl.alerts || []).forEach(a => items.push(alertItem(a)));  // null while Prometheus or Alertmanager is off: nothing shown (W-10, issue 1017)
    }
  }
  return items;
}

// one firing alert name (the backend groups Alertmanager's alerts by name) -> one line; a paging alert is bad, any other a warning
export function alertItem(a) {
  const bad = a.severity === 'page' || a.severity === 'critical', shown = (a.nodes || []).slice(0, 4), more = (a.nodes || []).length - shown.length;
  const where = shown.length ? ` on ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}` : a.count > 1 ? ` (${a.count} times)` : '';
  return { kind: bad ? 'bad' : 'warn', icon: bad ? '✗' : '▲', text: `Alert ${a.name} is firing${where}.`, alert: a.name };
}

// one node -> the card: name, kind line, state (icon + words), a load bar only when measured, one detail line
export function homeNodeCard(n) {
  const gpu = n.kind === 'gpu' || n.kind === 'real-gpu' || n.gpus > 0, k8s = n.kind === 'k8s';
  const kind = k8s ? 'Kubernetes' : gpu ? `GPU${n.gpus ? ' · ' + n.gpus + ' GPU' + (n.gpus === 1 ? '' : 's') : ''}` : 'CPU';
  const load = n.gpu_util == null ? null : Math.max(0, Math.min(100, Math.round(n.gpu_util)));
  const bits = [];
  if (n.gpu_util != null) bits.push(`${n.gpus_busy ?? 0} of ${n.gpus} GPUs busy`);
  if (n.temp != null) bits.push(Math.round(n.temp) + ' °C');
  if (!bits.length) bits.push(n.power || 'no live reading');
  return { name: n.name, kind, state: n.state, icon: STATE_TEXT[n.state] || '?', label: n.label || n.state, load, detail: bits.join(' · ') };
}

// {service: up} -> [{name, up, icon, text, real}] in the order given, down ones counted by the caller
export function homeServices(services, realSet) {
  return Object.entries(services).map(([name, up]) => ({ name, up: !!up, icon: up ? '✓' : '✗', text: up ? 'answering' : 'not answering', real: realSet.has(name) }));
}

// "how many of how many" for the header line under the title
export function homeSummary(cl) {
  if (!cl) return 'Waiting for the first snapshot…';
  const sc = servicesCount(cl.services);
  if (sc.stackDown) return 'The simulation stack is not running.';
  const ok = cl.nodes.filter(n => n.state === 'ok').length;
  return `${ok} of ${cl.nodes.length} nodes healthy · ${sc.words} services answering`;
}
