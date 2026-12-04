// The page's shared mutable state: one object, because an ES module cannot assign to a binding it imports.
// Read and write it as S.name from any module; values that never change stay constants in their own module.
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
  svcOut: {},
  svcLane: {},
  sshLanes: {},
  flowEs: null,
  flowPaused: false,
  flowCursor: 0,
  dots: [],
  raf: 0,
  recent: [],
  flowSnap: null,
  trPrev: null,       // Test run: the preview of the chosen scenario
  trLast: null,       // Test run: the last /api/scenarios/run state
  trRun: null,        // Test run: the last run seen ({name, startedAt, finishedAt, base, speed})
  flowLevel: 0,
  flowNodes: '',
  tiles: {},
  groupOpen: null,    // a very large cluster (issue 335): the node group whose nodes are shown under the group tiles; null = all collapsed
  groupPage: 0,       // the page of that group's nodes
  groupSpots: {},
  groupItems: null,   // the frame's tile items while groups are on: ui_shots.py walks Tab against groupTabStops(groupItems)     // node name -> its group tile, for a node that has no tile of its own (fault dots end there)
  svcPos: {},
  popOpener: null,
  unitNow: 1.5,
  flowFitKey: '',
  levelPin: null,
  circuit: false, m3d: false, m3dLive: false, webgl: false,  // m3d: the 3D topology is the view (issue 1052)
  treeWas: false,
  cvLayer: 'all',
  pool: null, poolFilter: 'all', poolPage: 0, zoomHold: false, zoomTok: 0, trReq: false,
  cvSig: '',
  dived: false,
  lastOvSig: '',
  focusId: null,
  blastNow: null,
  blastTimer: 0,
  lens: 'all',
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
  runSel: null,       // Run layer (ADR 0086): the step chosen in the rail, a badge or the phone sheet; null follows the run
  runHidden: '',      // a finished run or a preview taken off the diagram (runKey: 'name@started', 'preview:name')
  runSheetOff: '',    // the phone sheet hidden for this run (runKey)
  runStopHide: '',    // Stop was pressed on this page for this run: once it stops, the diagram goes back to plain (ADR 0086 phase 2)
  replay: null,       // replaying a run that has ended (ADR 0086 phase 3): {key: runKey, at: index of the recorded step}; null: the run as it ended
};
