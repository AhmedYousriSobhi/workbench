import { S } from './state.js';
import { nodeList } from './inspector.js';
import { scoped, svcList } from './flowstate.js';
import { servicesCount } from './servicecount.js';
import { kindOf } from './svg.js';

// The cluster as the page's other views read it: its name(s) and the facts counted from the snapshot (the old diagram's levels are gone, ADR 0092).
export const CLUSTER_NAME = 'workbench';
export function clusterList() { try { const c = JSON.parse(S.lastCluster); return c.clusters && c.clusters.length ? c.clusters.map(x => x.name) : [CLUSTER_NAME]; } catch (e) { return [CLUSTER_NAME]; } }
export const clusterTitle = () => S.activeCluster || clusterList()[0];
export function clusterFacts() {
  const nodes = nodeList(), groups = [['Compute nodes', nodes.filter(n => n.kind === 'compute')], ['GPU nodes', nodes.filter(n => kindOf(n) === 'gpu')], ['Kubernetes nodes', nodes.filter(n => n.kind === 'k8s')]].filter(x => x[1].length);
  const sc = S.lastCluster ? scoped() : {}, svcs = svcList(), snap = S.flowSnap && { ...S.flowSnap, reachable: sc.reachable || S.flowSnap.reachable, faults: sc.faults ?? S.flowSnap.faults }, svcCount = servicesCount(sc.services), off = !snap || svcCount.stackDown;
  return { nodes, groups, svcs, snap, off, svcCount, answers: sc.services || {}, up: svcCount.up, ok: nodes.filter(n => n.state === 'ok').length, faults: snap ? snap.faults || 0 : 0 };
}
