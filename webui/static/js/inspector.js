import { S } from './state.js';
import { scoped } from './flowstate.js';
import { $, esc } from './util.js';
import { bindCopy, connections } from './connections.js';

// The Topology tab's list view: the node panel's frame, the Connections summary and the Timeline pane. The hover tips and pop-ups of the old
// diagram's parts went with it (ADR 0092); the 3D view has its own inspector.
export function nodeList() { try { return S.lastCluster ? scoped().nodes : []; } catch (e) { return []; } }
export const dockWide = () => matchMedia('(min-width:1100px)').matches;  // wide: the selected part is shown in the Inspector rail; narrow: a pop-up beside the part (#319)
export async function paintReach() {  // the Connections table in short, for when nothing is selected: part, address, copy the command
  const rows = await connections(); if (!rows.length) return;
  $('reach-sum').textContent = `Addresses and commands (${rows.length})`;  // folded: 21 rows made the tab 3 screens tall (issue 1049)
  $('reach').innerHTML = rows.map(e => `<li><b>${esc(e.name)}</b><code>${esc(e.address)}</code><button class="btn small copy" data-copy="${esc(e.command)}" aria-label="Copy the command for ${esc(e.name)}">Copy</button></li>`).join(''); bindCopy();
}
export function showPane(which) { for (const [k, id] of [['conn', 'ipane-conn'], ['time', 'dock']]) { $(id).hidden = k !== which; $('it-' + k).setAttribute('aria-pressed', k === which); } }
export const paintInspector = () => {
  const sel = !$('nodepane').hidden;
  $('inspect-empty').hidden = sel; $('nodeswrap').classList.toggle('detail', sel); if (sel) showPane('conn');
};
export const clusterNow = () => { try { return scoped(); } catch (e) { return { nodes: [], services: {}, logins: [] }; } };
export function init() {
  $('it-conn').onclick = () => showPane('conn'); $('it-time').onclick = () => showPane('time');
}
