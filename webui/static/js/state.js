export const S = {
  lastLog: [],
  lastGov: null,
  lastCl: null,
  clusterTimer: undefined,
  lastCluster: '',
  flashTimer: undefined,
  planTimer: undefined,
  planQuery: '',
  armed: 0,
  shapes: {},
  bmcSaved: null,
  bmcOn: undefined,
  bmcOff: new Set(),
  bmcMb: 32,
  loginModes: [],
  loginMax: 8,
  partsDrawn: false,
  nhcState: null,
  nhcDrag: null,
  nhcPending: null,
  connCache: null,
  openNode: null,
  openerEl: null,
  activeCluster: null, // the cluster the page is showing in full (#327); null = the single cluster, or the overview
  flowEs: null,
  flowCursor: 0,
  recent: [],
  flowSnap: null,
  trPrev: null,       // Test run: the preview of the chosen scenario
  trLast: null,       // Test run: the last /api/scenarios/run state
  trRun: null,        // Test run: the last run seen ({name, startedAt, finishedAt, base, speed})
  flowLevel: 0,
  m3d: false, v2d: false, v2dSel: null, v2dLink: null, v2dHover: null, v2dPlane: 'all', v2dLegend: true, v2dStyle: 'badge', m3dLive: false, webgl: false,  // m3d: the 3D topology is the view (issue 1052)
  chipTimer: undefined,
  pollTimer: undefined,
  trSel: null,
  trPart: null,
  trPath: null,
  monLinks: [],
  dbdLink: null,
  slurmNodes: null, slurmReasons: null, slurmJobs: null, nodeTickets: null,
  change: null, changes: [], applying: false, planStates: null, partsNow: null, partLabels: null, loginsNow: null,  // Cluster architecture: Slurm node states read when it opened; what runs now (Review changes)
  trPrevOut: null,
  trHist: [],
  trRange: 300, // what this page was told since it opened (the counters are read live; nothing is stored on the server)
  trOff: {},
  trRows: [],
  trGhosts: [],
  trOrd: {},
  trPlane: 'all',
  trZoom: 1,
  slurmAt: 0,
  runHidden: '',      // a finished run or a preview taken off the diagram (runKey: 'name@started', 'preview:name')
  runStopHide: '',    // Stop was pressed on this page for this run: once it stops, the diagram goes back to plain (ADR 0086 phase 2)
  replay: null,       // replaying a run that has ended (ADR 0086 phase 3): {key: runKey, at: index of the recorded step}; null: the run as it ended
};
