/* workbench 3D view (webui/static/model3d): one page, a 2.5D model of the cluster you can zoom from the fleet down to one node.
   Reads the same API as the main page (/api/cluster, /api/slurm-stats, /api/traffic, /api/scenarios...) when served by the web UI;
   opened any other way it runs on built-in sample data. Plain ES modules, no build step (ADR 0007); three.js r160 is vendored.
   The page runs under the main page's CSP (ADR 0047): no inline script or style; markup carries data-s and the CSSOM applies it. */
import * as THREE from './vendor/three.module.min.js';
import {EffectComposer} from './vendor/jsm/postprocessing/EffectComposer.js';
import {RenderPass} from './vendor/jsm/postprocessing/RenderPass.js';
import {UnrealBloomPass} from './vendor/jsm/postprocessing/UnrealBloomPass.js';
import {OutputPass} from './vendor/jsm/postprocessing/OutputPass.js';
import {RoomEnvironment} from './vendor/jsm/environments/RoomEnvironment.js';
import {RoundedBoxGeometry} from './vendor/jsm/geometries/RoundedBoxGeometry.js';
import {Reflector} from './vendor/jsm/objects/Reflector.js';
import {OutlinePass} from './vendor/jsm/postprocessing/OutlinePass.js';
import {BokehPass} from './vendor/jsm/postprocessing/BokehPass.js';
import {computeHomeBox,default3dTheme,dockCollapsed,loginPositions,pulseArcPoints,pulseScaleForDist,serviceFilter,serviceLayout,serviceTrunks,wireLodScale} from '../js/m3dmodel.js';

/* Mounted twice over: standalone (/3d: ROOT is the document, RE its body) or inside the page's Topology tab (ROOT is a shadow root, RE the host
   element), so the page's CSS, ids and shortcuts and the model's never meet. dispose() stops every timer, listener and the render loop and gives the
   WebGL context back; the page mounts the view only while it is shown (ADR 0092). */
export async function mount(ROOT,RE,FEED){  // FEED (the page's own data, optional): {cluster(), gov(), refresh()}; without it the view polls the API itself
let RUN=true,QUIET=false;const TIMERS=[],KEYS=new AbortController();  // QUIET: a selection the page asked for is not reported back to it
const FROM2D=!!(FEED&&FEED.from2d&&FEED.from2d());
const SI=(f,t)=>{const i=window.setInterval(()=>{if(document.hidden)return;f()},t);TIMERS.push(i);return i};  // a hidden page runs none of the scene's timers; the frames stop on their own
const OV=ROOT===document?document.body:ROOT;  // where overlays (search, help, pickers) go: the body, or inside the shadow root
const ACTIVE=()=>RE.isConnected&&RE.getClientRects().length>0;  // a hidden tab takes no keys
const onKey=(f,c)=>window.addEventListener('keydown',e=>{if(ACTIVE())f(e)},{capture:!!c,signal:KEYS.signal});
const $=(s,r=ROOT)=>r.querySelector(s)||(RUN?null:document.createElement('div')),$$=(s,r=ROOT)=>[...r.querySelectorAll(s)];  // after dispose() a late reply finds a throwaway element, not null
/* the page CSP allows no inline style attributes, so markup carries data-s and this applies it through the CSSOM (which the CSP allows) */
const applyS=el=>{if(el.nodeType!==1)return;if(el.hasAttribute('data-s'))el.style.cssText=el.getAttribute('data-s');el.querySelectorAll('[data-s]').forEach(e=>{e.style.cssText=e.getAttribute('data-s')})};
const MO=new MutationObserver(ms=>{for(const m of ms){if(m.type==='attributes')applyS(m.target);else m.addedNodes.forEach(applyS)}});MO.observe(ROOT,{subtree:true,childList:true,attributes:true,attributeFilter:['data-s']});
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const rnd=(a,b)=>a+Math.random()*(b-a),clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),sum=a=>a.reduce((x,y)=>x+y,0),pick=a=>a[Math.floor(Math.random()*a.length)];
const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- palette ---------- */
const HEX={access:0x5ab4ff,control:0xc9ced6,k8s:0x8b93ff,mon:0xb6e36b,mgmt:0xff8fb8,cpu:0x3ee0c8,gpu:0xc58cff,jira:0xffa24d,ok:0x3fe0a1,warn:0xffc04d,bad:0xff5b5b,off:0x4a4c55,accent:0x5fe3d1};
const CSSC=k=>`var(--${k})`;
const STC={ok:HEX.ok,warn:HEX.warn,bad:HEX.bad,off:HEX.off};

/* ---------- live data: when the workbench web UI serves this page, read the real cluster; otherwise run on sample data ---------- */
const API=async(p,o={})=>{const r=await fetch(p,{credentials:'same-origin',...o,headers:{'X-Requested-With':'workbench',...(o.headers||{})}});if(!r.ok)throw new Error(r.status+' '+(await r.text()).slice(0,160));return r.json()};
const LIVEDATA=await (async()=>{if(location.protocol==='file:'||/claudeusercontent|claude\.ai/.test(location.host))return null;try{const j=(FEED&&FEED.cluster())||await API('/api/cluster');return j&&Array.isArray(j.nodes)&&j.nodes.length?j:null}catch(e){return null}})();
window.LIVE=!!LIVEDATA;
const KIND={compute:'cpu',gpu:'gpu','real-gpu':'gpu',k8s:'k8s','k8s-cpu':'k8s','k8s-gpu':'k8s'};
/* ---------- data ---------- */
const NODES=LIVEDATA?LIVEDATA.nodes.map(r=>({id:r.name,k:KIND[r.kind]||'cpu',cpus:null,mem:null,temp:r.temp??40,gpus:r.gpus||0,jobs:[],live:1})):[
 {id:'cn001',k:'cpu',cpus:8,mem:4,temp:45,jobs:[]},{id:'cn002',k:'cpu',cpus:8,mem:4,temp:47,jobs:[{id:4211,u:'alice',n:'train-resnet'}]},
 {id:'cn003',k:'cpu',cpus:8,mem:4,temp:46,jobs:[]},{id:'cn004',k:'cpu',cpus:8,mem:4,temp:48,jobs:[{id:4214,u:'bob',n:'mpi-hello'}]},
 {id:'gpu001',k:'gpu',cpus:64,mem:16,temp:44,gpus:8,jobs:[{id:4209,u:'alice',n:'llm-finetune'}]},{id:'gpu002',k:'gpu',cpus:64,mem:16,temp:41,gpus:8,jobs:[]},
 {id:'kcn001',k:'k8s',cpus:64,mem:256,temp:40,jobs:[]},{id:'kcn002',k:'k8s',cpus:64,mem:256,temp:40,jobs:[]},
 {id:'kgpu001',k:'k8s',cpus:128,mem:1024,temp:42,gpus:8,jobs:[]},{id:'kgpu002',k:'k8s',cpus:128,mem:1024,temp:42,gpus:8,jobs:[]}];
NODES.forEach(n=>Object.assign(n,{power:true,bcm:'UP',f:new Set(),drain:'',ev:'—',cpu:n.jobs.length?rnd(55,80):rnd(2,9),gu:n.gpus?Array.from({length:n.gpus},()=>n.jobs.length?rnd(80,97):0):null}));
const N=Object.fromEntries(NODES.map(n=>[n.id,n]));
const SV_ALL=[
 {id:'slurmrestd',n:'slurmrestd',tag:'REST',real:1,pl:'control',addr:'http://localhost:6820',cmd:'curl -H "X-SLURM-USER-TOKEN: $SLURM_JWT" localhost:6820/slurm/v0.0.42/nodes',paths:['GET /slurm/v0.0.42/nodes','GET /slurm/v0.0.42/jobs'],w:2},
 {id:'bmc',n:'BMC farm',tag:'BMC',pl:'mgmt',svk:'bmc-farm',addr:'https://localhost:8443',cmd:'curl -k https://localhost:8443/redfish/v1/Systems',paths:['GET /redfish/v1/Systems/{n}','GET /redfish/v1/Chassis/{n}/Thermal'],w:3},
 {id:'bcm',n:'BCM',tag:'BCM',pl:'mgmt',svk:'bcm-mock',addr:'http://localhost:8081',cmd:'cmsh -c "device; list"',paths:['GET /rest/v1/device','GET /rest/v1/device/{n}'],w:1},
 {id:'jira',n:'Jira',tag:'JIRA',pl:'mgmt',svk:'jira-mock',addr:'http://localhost:8080',cmd:"curl 'localhost:8080/rest/api/2/search?jql=labels=workbench'",paths:['GET /rest/api/2/search','GET /rest/api/2/issue/OPS-100'],w:1},
 {id:'jirareal',n:'Jira (real)',tag:'JIRA',real:1,pl:'mgmt',svk:'jira-real',liveOnly:1,addr:'http://localhost:8082',cmd:"curl 'localhost:8082/rest/api/2/serverInfo'",paths:['GET /rest/api/2/serverInfo'],w:.5},
 {id:'gpuexp',n:'GPU exporter',tag:'DCGM',pl:'mon',svk:'gpu-exporter',addr:'http://localhost:9400/metrics',cmd:'curl localhost:9400/metrics',paths:['GET /metrics'],w:3},
 {id:'dcgm',n:'DCGM exporter',tag:'DCGM',real:1,pl:'mon',svk:'dcgm-exporter',liveOnly:1,addr:'http://localhost:9402/metrics',cmd:'curl localhost:9402/metrics',paths:['GET /metrics'],w:1},
 {id:'realgpu',n:'Real GPU',tag:'GPU',real:1,pl:'mon',svk:'real-gpu',liveOnly:1,addr:'http://localhost:9403/metrics',cmd:'curl localhost:9403/metrics',paths:['GET /metrics'],w:1},
 {id:'prom',n:'Prometheus',tag:'PROM',real:1,pl:'mon',monStack:1,addr:'http://localhost:9090',cmd:"curl 'localhost:9090/api/v1/query?query=up'",paths:['GET /api/v1/query?query=up'],w:2},
 {id:'grafana',n:'Grafana',tag:'GRAF',real:1,pl:'mon',monStack:1,addr:'http://localhost:3000',cmd:'curl localhost:3000/api/health',paths:['GET /api/health'],w:.5},
 {id:'alert',n:'Alertmanager',tag:'ALRT',real:1,pl:'mon',monStack:1,addr:'http://localhost:9093',cmd:'curl localhost:9093/api/v2/alerts',paths:['GET /api/v2/alerts'],w:.5}];
const SV=serviceFilter(SV_ALL,LIVEDATA);
SV.forEach(s=>Object.assign(s,{mode:null,b:Array(40).fill(0),eb:Array(40).fill(0)}));
if(!LIVEDATA)for(let i=0;i<40;i++)SV.forEach(s=>s.b[i]=Math.round(s.w*rnd(1,2.2)));
const S=Object.fromEntries(SV.map(s=>[s.id,s]));
const LOGINS=LIVEDATA&&Array.isArray(LIVEDATA.logins)&&LIVEDATA.logins.length?LIVEDATA.logins:[{name:'login',mode:'ssh',port:2222,ip:'10.141.255.254'}];
const MODESUB={ssh:'login node · direct SSH',teleport:'login node · Teleport only',both:'login node · direct SSH + Teleport'};
const AC=Object.assign(
 Object.fromEntries(LOGINS.map((lg,i)=>{const m=lg.mode||'ssh',pt=lg.port||(m==='teleport'?null:2222+i),ip=lg.ip||`10.141.255.${254-i}`;
  return[lg.name,{n:lg.name,sub:MODESUB[m]||MODESUB.ssh,addr:pt?`localhost:${pt}`:ip,ip,mode:m,
   cmd:m==='teleport'?`tsh ssh alice@${lg.name}`:`ssh -p ${pt||2222} alice@localhost`,pl:'access'}]})),
 {teleport:{n:'Teleport proxy',sub:'certificate SSH gateway',addr:'localhost:3080',cmd:'tsh login --proxy=localhost:3080 --user=alice',pl:'access'},
  jump:{n:'Jump host',sub:'bastion',addr:'localhost:2220',cmd:'ssh -J alice@localhost:2220 alice@cn003',pl:'access'},
  ctld:{n:'slurmctld',sub:'Slurm controller · real',addr:':6817',cmd:'sinfo',pl:'control'},
  dbd:{n:'slurmdbd',sub:'accounting + MariaDB · real',addr:':6819',cmd:'sacctmgr show cluster',pl:'control'},
  kubectl:{n:'kubectl',sub:'from the login node',addr:'login node',cmd:'kubectl get nodes',pl:'k8s'},
  apisrv:{n:'kube-apiserver',sub:'etcd · KWOK nodes',addr:'https://localhost:6443',cmd:'kubectl get nodes -o wide',pl:'k8s'}});
Object.values(AC).forEach(a=>a.down=false);
/* what this cluster has (issue 1055): a part that is not in the selection is not drawn. Standalone with sample data has everything. */
const HAS=(()=>{if(!LIVEDATA)return{cpu:true,gpu:true,k8s:true,teleport:true,jump:true};const sv=LIVEDATA.services||{},ks=NODES.map(n=>n.k);
 return{cpu:ks.includes('cpu'),gpu:ks.includes('gpu'),k8s:ks.includes('k8s')||'k8s-api' in sv,teleport:'teleport' in sv,jump:'jump' in sv}})();
const POOLS=['cpu','gpu','k8s'].filter(k=>HAS[k]);
const GX=HAS.cpu?8.6:3.8;  // the GPU rack takes the CPU rack's place when there is none
/* The layout follows what the cluster has (issue 1055): the access column holds the login, Teleport (z -3.5) and the jump host (z 0); the Kubernetes band sits
   under it, so without the jump host it moves up by one slot, and the services row moves up with it, or into the room Kubernetes would have taken. */
const KS=HAS.jump?0:-3.5,KZ=4+KS;
const DZ=HAS.k8s?KS:-3;
const ACHAS=id=>id==='teleport'?HAS.teleport:id==='jump'?HAS.jump:id==='kubectl'||id==='apisrv'?HAS.k8s:true;
const ST={tk:[],seq:101,feed:[],mem:9.4,run:null};
const MODE={'503':'answering 503','429':'rate limiting (429)',slow:'slow answers',tls:'TLS certificate expired'};
const nodeSt=n=>n.unknown?'off':!n.power?'off':(n.f.has('xid')||n.f.has('notready'))?'bad':(n.f.size||n.drain)?'warn':'ok';
const slurmSt=n=>n.slst?n.slst:n.k==='k8s'?(n.f.has('notready')?'NotReady':'Ready'):!n.power?'down':n.drain?(n.jobs.length?'draining':'drained'):n.jobs.length?(n.k==='gpu'?'mixed':'allocated'):'idle';
const svcSt=s=>!s.mode?'ok':(s.mode==='429'||s.mode==='slow')?'warn':'bad';
const RANK={ok:0,off:1,warn:2,bad:3};
const stOf=id=>id.startsWith('pool-')?NODES.filter(n=>'pool-'+n.k===id).map(nodeSt).reduce((a,b)=>RANK[b]>RANK[a]?b:a,'ok'):id.startsWith('n-')?nodeSt(N[id.slice(2)]):id.startsWith('s-')?svcSt(S[id.slice(2)]):AC[id]?(AC[id].down?'bad':'ok'):'ok';

/* ---------- renderer, scene, camera ---------- */
const stage=$('#stage'),canvas=$('#c');
const renderer=new THREE.WebGLRenderer({canvas,antialias:true,powerPreference:'high-performance'});
renderer.setPixelRatio(Math.min(devicePixelRatio,2));
renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFShadowMap;
renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.22;
const BG=0x0a0b0e;
const scene=new THREE.Scene();scene.background=new THREE.Color(BG);
const pmrem=new THREE.PMREMGenerator(renderer);scene.environment=pmrem.fromScene(new RoomEnvironment(),0.04).texture;
/* a slightly perspective camera at a low angle: near things feel near */
const FOV=24,PITCH=THREE.MathUtils.degToRad(30),TH=Math.tan(THREE.MathUtils.degToRad(FOV/2));let ASP=1;
const camera=new THREE.OrthographicCamera(-1,1,1,-1,-400,900);
const HOMET=new THREE.Vector3(-1.5,0,1.2);
const cam={target:HOMET.clone(),dist:90,yaw:Math.PI/4,base:Math.PI/4,pitch:PITCH};
let anim=null,HOMED=90,lastInput=performance.now();
const WALLS=[];
function placeCamera(){const d=new THREE.Vector3(Math.sin(cam.yaw)*Math.cos(cam.pitch),Math.sin(cam.pitch),Math.cos(cam.yaw)*Math.cos(cam.pitch));
 camera.position.copy(cam.target).addScaledVector(d,200);camera.lookAt(cam.target);const hh=cam.dist*TH;Object.assign(camera,{top:hh,bottom:-hh,left:-hh*ASP,right:hh*ASP});camera.updateProjectionMatrix();camera.updateMatrixWorld();
 WALLS.forEach(w=>{w.g.visible=w.side==='z'?Math.cos(cam.yaw)>.05:Math.sin(cam.yaw)>.05})}
/* lights: warm key with soft shadows, cool rim that draws edges, low sky fill */
scene.add(new THREE.HemisphereLight(0xc4ccff,0x121216,.55));
const key=new THREE.DirectionalLight(0xffe7cf,3.1);key.position.set(-18,30,22);key.castShadow=true;key.shadow.mapSize.set(2048,2048);
Object.assign(key.shadow.camera,{left:-28,right:28,top:22,bottom:-22,near:1,far:90});key.shadow.bias=-.0003;key.shadow.normalBias=.03;scene.add(key);
const rim=new THREE.DirectionalLight(0x5fb4ff,1.35);rim.position.set(22,10,-26);scene.add(rim);
const rim2=new THREE.DirectionalLight(0xff9a6b,.45);rim2.position.set(-26,8,-6);scene.add(rim2);
/* post: outline for hover and selection, depth of field when close, bloom for things that emit light */
const composer=new EffectComposer(renderer);composer.addPass(new RenderPass(scene,camera));
const outline=new OutlinePass(new THREE.Vector2(256,256),scene,camera);Object.assign(outline,{edgeStrength:6,edgeGlow:0,edgeThickness:1});outline.visibleEdgeColor.set(0xff4f9a);outline.hiddenEdgeColor.set(0x1d4a45);composer.addPass(outline);
const bokeh=new BokehPass(scene,camera,{focus:90,aperture:.00002,maxblur:.006});bokeh.enabled=false;composer.addPass(bokeh);
const bloom=new UnrealBloomPass(new THREE.Vector2(256,256),.22,.3,.95);composer.addPass(bloom);composer.addPass(new OutputPass());

/* ---------- materials and textures ---------- */
function canvasTex(w,h,draw,srgb=true){const c=document.createElement('canvas');c.width=w;c.height=h;draw(c.getContext('2d'),w,h);const t=new THREE.CanvasTexture(c);if(srgb)t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=8;return t}
const BRUSH=canvasTex(512,512,(g,w,h)=>{g.fillStyle='#4b5059';g.fillRect(0,0,w,h);g.filter='blur(.6px)';for(let i=0;i<1400;i++){const y=Math.random()*h,a=Math.random()*.022;g.fillStyle=`rgba(255,255,255,${a})`;g.fillRect(0,y,w,1);g.fillStyle=`rgba(0,0,0,${a*1.4})`;g.fillRect(0,Math.random()*h,w,1)}});
const MESH=canvasTex(256,256,(g,w,h)=>{g.fillStyle='#16181c';g.fillRect(0,0,w,h);for(let y=6;y<h;y+=10)for(let x=(y/10%2)*5+4;x<w;x+=10){g.fillStyle='#07080a';g.beginPath();g.arc(x,y,3,0,7);g.fill();g.fillStyle='rgba(255,255,255,.05)';g.beginPath();g.arc(x+.7,y+.7,3,0,7);g.fill()}});
MESH.wrapS=MESH.wrapT=THREE.RepeatWrapping;
const TILE=canvasTex(512,512,(g,w,h)=>{g.fillStyle='#15171c';g.fillRect(0,0,w,h);g.fillStyle='rgba(255,255,255,.075)';g.fillRect(0,0,w,3);g.fillRect(0,0,3,h);g.fillStyle='rgba(0,0,0,.35)';g.fillRect(0,h-2,w,2);g.fillRect(w-2,0,2,h)});
TILE.wrapS=TILE.wrapT=THREE.RepeatWrapping;
const BLOB=canvasTex(256,256,(g,w,h)=>{const r=g.createRadialGradient(w/2,h/2,8,w/2,h/2,w/2);r.addColorStop(0,'rgba(0,0,0,.85)');r.addColorStop(.55,'rgba(0,0,0,.35)');r.addColorStop(1,'rgba(0,0,0,0)');g.fillStyle=r;g.fillRect(0,0,w,h)},false);
const GLOWR=canvasTex(256,256,(g,w,h)=>{const r=g.createRadialGradient(w/2,h/2,0,w/2,h/2,w/2);r.addColorStop(0,'rgba(255,255,255,1)');r.addColorStop(.4,'rgba(255,255,255,.35)');r.addColorStop(1,'rgba(255,255,255,0)');g.fillStyle=r;g.fillRect(0,0,w,h)},false);
const FADE=canvasTex(8,256,(g,w,h)=>{const r=g.createLinearGradient(0,0,0,h);r.addColorStop(0,'rgba(255,255,255,0)');r.addColorStop(.75,'rgba(255,255,255,.55)');r.addColorStop(1,'rgba(255,255,255,1)');g.fillStyle=r;g.fillRect(0,0,w,h)},false);
const std=(color,o={})=>new THREE.MeshStandardMaterial({color,roughness:Math.max(.62,o.r??.7),metalness:Math.min(.15,o.m??.1),emissive:o.e??0,emissiveIntensity:o.ei??1,envMapIntensity:(o.env??.7)*.45,transparent:!!o.t,opacity:o.o??1,map:o.map||null,depthWrite:o.dw??true});
const CSCR=[],SIGNS=[],LANES=[],DECALS=[],RRING={};
const SVL=serviceLayout(SV),SVCX=i=>SVL.xs[i],SVRUNS=SVL.runs;let DIVM=null;
const glow=(hex,k=2.2)=>new THREE.MeshBasicMaterial({color:new THREE.Color(hex).multiplyScalar(k),toneMapped:false});
const MAT={cab:std(0xffffff,{r:.42,m:.8,map:BRUSH,env:.9}),cabDark:std(0x15171b,{r:.5,m:.6}),srv:std(0x2a2e35,{r:.36,m:.7,env:1}),app:std(0xffffff,{r:.4,m:.75,map:BRUSH,env:.9}),dark:std(0x111216,{r:.6,m:.4}),
 mesh:std(0xffffff,{r:.6,m:.5,map:MESH}),glass:std(0xa9c2d8,{r:.04,m:.9,t:true,o:.14,env:1.6,dw:false}),rubber:std(0x121317,{r:.75,m:.05}),wall:std(0x16181d,{r:.8,m:.1}),handle:std(0x8a9099,{r:.25,m:1})};
const rbox=(w,h,d,mat,r=.06,seg=3)=>{const m=new THREE.Mesh(new RoundedBoxGeometry(w,h,d,seg,Math.min(r,w/2-.001,h/2-.001,d/2-.001)),mat);m.castShadow=m.receiveShadow=true;return m};
const box=(w,h,d,mat)=>{const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat);m.castShadow=m.receiveShadow=true;return m};
const flat=(w,d,mat,y=.01)=>{const m=new THREE.Mesh(new THREE.PlaneGeometry(w,d),mat);m.rotation.x=-Math.PI/2;m.position.y=y;return m};
function blob(x,z,w,d,o=.8){const m=flat(w,d,new THREE.MeshBasicMaterial({map:BLOB,transparent:true,opacity:o,depthWrite:false}),.02);m.position.x=x;m.position.z=z;m.renderOrder=1;scene.add(m)}
const faceplate=(name,kind)=>canvasTex(512,64,(g,w,h)=>{g.fillStyle='#1c1f24';g.fillRect(0,0,w,h);
 if(kind==='gpu'){for(let x=150;x<w-40;x+=9){g.fillStyle='#0b0c0e';g.fillRect(x,10,5,h-20)}}
 else{for(let i=0;i<8;i++){const x=150+i*40;g.fillStyle='#121418';g.fillRect(x,9,34,h-18);g.fillStyle='#2b2f36';g.fillRect(x+2,11,30,4);g.fillStyle='#0a0b0d';g.fillRect(x+4,22,26,h-36)}}
 g.fillStyle='#d9dbe0';g.font='600 22px "JetBrains Mono", monospace';g.textBaseline='middle';g.fillText(name,34,h/2+1)});
/* icons for the parts: simple line drawings on a coloured tile, the same set in every look */
function drawIcon(g,kind,x,y,s,col){g.save();g.translate(x,y);g.scale(s/100,s/100);g.strokeStyle=col;g.fillStyle=col;g.lineWidth=8;g.lineCap='round';g.lineJoin='round';const P=(...a)=>{g.beginPath();g.moveTo(a[0],a[1]);for(let i=2;i<a.length;i+=2)g.lineTo(a[i],a[i+1]);g.stroke()};
 if(kind==='prompt'){P(18,30,42,50,18,70);P(52,72,82,72)}
 else if(kind==='arrow'){P(16,50,80,50);P(58,28,82,50,58,72);g.lineWidth=6;P(16,22,16,78)}
 else if(kind==='wheel'){g.beginPath();for(let i=0;i<7;i++){const a=-Math.PI/2+i*2*Math.PI/7;g.lineTo(50+38*Math.cos(a),50+38*Math.sin(a))}g.closePath();g.stroke();g.beginPath();g.arc(50,50,10,0,7);g.stroke();for(let i=0;i<7;i++){const a=-Math.PI/2+i*2*Math.PI/7;P(50+10*Math.cos(a),50+10*Math.sin(a),50+30*Math.cos(a),50+30*Math.sin(a))}}
 else if(kind==='tower'){g.strokeRect(26,14,48,72);P(36,32,64,32);P(36,48,64,48);g.beginPath();g.arc(50,68,5,0,7);g.fill()}
 else if(kind==='db'){g.beginPath();g.ellipse(50,24,30,10,0,0,7);g.stroke();P(20,24,20,76);P(80,24,80,76);g.beginPath();g.ellipse(50,76,30,10,0,0,Math.PI);g.stroke();g.beginPath();g.ellipse(50,50,30,10,0,0,Math.PI);g.stroke()}
 else if(kind==='shield'){g.beginPath();g.moveTo(50,12);g.lineTo(82,24);g.quadraticCurveTo(80,70,50,88);g.quadraticCurveTo(20,70,18,24);g.closePath();g.stroke();P(36,50,46,60,66,40)}
 else if(kind==='braces'){P(36,16,26,22,26,42,16,50,26,58,26,78,36,84);P(64,16,74,22,74,42,84,50,74,58,74,78,64,84)}
 else if(kind==='bolt'){g.beginPath();g.moveTo(56,10);g.lineTo(26,56);g.lineTo(48,56);g.lineTo(42,90);g.lineTo(74,42);g.lineTo(52,42);g.closePath();g.stroke()}
 else if(kind==='grid'){[[18,18],[56,18],[18,56],[56,56]].forEach(([a,b])=>g.strokeRect(a,b,26,26))}
 else if(kind==='ticket'){g.beginPath();g.moveTo(14,30);g.lineTo(86,30);g.lineTo(86,42);g.arc(86,50,8,-Math.PI/2,Math.PI/2,true);g.lineTo(86,70);g.lineTo(14,70);g.lineTo(14,58);g.arc(14,50,8,Math.PI/2,-Math.PI/2,true);g.closePath();g.stroke();g.setLineDash([6,8]);P(58,32,58,68);g.setLineDash([])}
 else if(kind==='chip'){g.strokeRect(28,28,44,44);for(let i=0;i<3;i++){const o=36+i*14;P(o,14,o,28);P(o,72,o,86);P(14,o,28,o);P(72,o,86,o)}g.fillRect(42,42,16,16)}
 else if(kind==='flame'){g.beginPath();g.moveTo(50,88);g.bezierCurveTo(18,80,20,48,40,30);g.bezierCurveTo(40,46,50,50,52,40);g.bezierCurveTo(56,26,52,18,58,10);g.bezierCurveTo(84,30,86,78,50,88);g.stroke()}
 else if(kind==='chart'){P(16,16,16,84,86,84);P(24,70,42,48,58,60,82,26)}
 else if(kind==='bell'){g.beginPath();g.moveTo(22,72);g.quadraticCurveTo(28,64,28,46);g.quadraticCurveTo(30,22,50,20);g.quadraticCurveTo(70,22,72,46);g.quadraticCurveTo(72,64,78,72);g.closePath();g.stroke();g.beginPath();g.arc(50,80,7,0,Math.PI);g.stroke();P(50,12,50,20)}
 g.restore()}
const ICON={login:'prompt',teleport:'shield',jump:'arrow',kubectl:'wheel',ctld:'tower',dbd:'db',apisrv:'wheel',slurmrestd:'braces',bmc:'bolt',bcm:'grid',jira:'ticket',jirareal:'ticket',gpuexp:'chip',dcgm:'chip',realgpu:'chip',prom:'flame',grafana:'chart',alert:'bell'};
LOGINS.forEach(lg=>{ICON[lg.name]='prompt'});
const ITEX={};
function iconTex(kind,hex){const k=kind+hex;if(ITEX[k])return ITEX[k];return ITEX[k]=canvasTex(256,256,(g,w,h)=>{g.clearRect(0,0,w,h);const c='#'+new THREE.Color(hex).getHexString();g.fillStyle=c;g.beginPath();g.roundRect(8,8,240,240,48);g.fill();g.fillStyle='rgba(0,0,0,.18)';g.beginPath();g.roundRect(8,200,240,48,[0,0,48,48]);g.fill();drawIcon(g,kind,38,34,180,'#ffffff')})}
function namePlate(icon,name,sub,hex){return canvasTex(512,200,(g,w,h)=>{g.fillStyle='#14161b';g.beginPath();g.roundRect(0,0,w,h,26);g.fill();const c='#'+new THREE.Color(hex).getHexString();g.fillStyle=c;g.beginPath();g.roundRect(14,14,172,172,30);g.fill();drawIcon(g,icon,36,36,128,'#ffffff');
 g.fillStyle='#f2f4f7';g.font='700 54px "Inter", sans-serif';g.textBaseline='middle';let fs=54;while(g.measureText(name).width>300&&fs>30){fs-=2;g.font=`700 ${fs}px "Inter", sans-serif`}g.fillText(name,204,82);g.fillStyle=c;g.font='600 30px "JetBrains Mono", monospace';g.fillText(sub,206,140)})}
const badge=(par,kind,hex,s,pos,rotY=0,rotX=0)=>{const m=new THREE.Mesh(new THREE.PlaneGeometry(s,s),new THREE.MeshBasicMaterial({map:iconTex(kind,hex),transparent:true,toneMapped:false}));m.position.copy(pos);m.rotation.set(rotX,rotY,0);m.raycast=()=>{};par.add(m);return m};
const plate=(text,hex)=>canvasTex(256,128,(g,w,h)=>{g.fillStyle='#15171b';g.fillRect(0,0,w,h);const c='#'+new THREE.Color(hex).getHexString();g.strokeStyle=c;g.globalAlpha=.5;g.lineWidth=3;g.strokeRect(10,10,w-20,h-20);g.globalAlpha=1;g.fillStyle=c;g.font='600 44px "JetBrains Mono", monospace';g.textAlign='center';g.textBaseline='middle';g.fillText(text,w/2,h/2+2)});

/* ---------- the model ---------- */
const OBJ={},PICK=[],FANS=[],HEATS=[],PANELS=[];
function reg(id,group,o){group.traverse(m=>{if(m.isMesh){m.userData.id=id;PICK.push(m)}});OBJ[id]=Object.assign({id,group},o);return OBJ[id]}
/* the floor: a slab with a glossy, reflective tiled surface, painted lanes and low back walls */
{const slab=rbox(42,.9,26,MAT.cabDark,.35,4);slab.position.set(-1,-.45,1);slab.castShadow=false;scene.add(slab);
 const mirror=new THREE.Mesh(new THREE.PlaneGeometry(41.4,25.4),new THREE.MeshStandardMaterial({color:0x1b1e24,roughness:.92,metalness:0}));mirror.receiveShadow=true;mirror.rotation.x=-Math.PI/2;mirror.position.set(-1,.001,1);scene.add(mirror);
 const top=flat(41.4,25.4,std(0xffffff,{r:.32,m:.25,map:TILE,t:true,o:.8,env:.6}),.004);TILE.repeat.set(20.7,12.7);top.position.x=-1;top.position.z=1;top.receiveShadow=true;scene.add(top);
 const lane=(x0,z0,x1,z1,hex,a=.07,svc=0)=>{LANES.push({a,hex,svc});const m=flat(x1-x0,z1-z0,new THREE.MeshBasicMaterial({color:hex,transparent:true,opacity:a,depthWrite:false}),.008);m.position.x=(x0+x1)/2;m.position.z=(z0+z1)/2;scene.add(m);
  const e=new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(x1-x0,z1-z0)),new THREE.LineBasicMaterial({color:new THREE.Color(hex).multiplyScalar(1.3),transparent:true,opacity:.45,toneMapped:false}));e.rotation.x=-Math.PI/2;e.position.copy(m.position).setY(.01);scene.add(e);const cm=new THREE.MeshBasicMaterial({color:hex,toneMapped:false,transparent:true,opacity:.0});const cg=new THREE.Group();scene.add(cg);
  [[(x0+x1)/2,z0,x1-x0+.2,.2],[(x0+x1)/2,z1,x1-x0+.2,.2],[x0,(z0+z1)/2,.2,z1-z0],[x1,(z0+z1)/2,.2,z1-z0]].forEach(([cx,cz,w,d])=>{const b=new THREE.Mesh(new THREE.BoxGeometry(w,.14,d),cm);b.position.set(cx,.07,cz);b.raycast=()=>{};cg.add(b)});
  Object.assign(LANES[LANES.length-1],{m,e,cm})};
 const decal=(text,x,z,w,sub)=>{const mk=light=>canvasTex(1024,160,(g,W,H)=>{g.clearRect(0,0,W,H);g.font='800 92px "Inter", sans-serif';g.fillStyle=light?'rgba(36,28,58,.55)':'rgba(230,236,245,.16)';g.textBaseline='top';g.fillText(text,8,6);if(sub){g.font='600 38px "JetBrains Mono", monospace';g.fillStyle=light?'rgba(36,28,58,.4)':'rgba(230,236,245,.12)';g.fillText(sub,12,112)}});
  const m=flat(w,w*160/1024,new THREE.MeshBasicMaterial({map:mk(false),transparent:true,depthWrite:false,toneMapped:false}),.012);m.position.set(x,.012,z);m.raycast=()=>{};scene.add(m);DECALS.push({m,dark:m.material.map,light:null,mk})};
 decal('SLURM CLUSTER',-8.6,-10.05,6.4,'login · control · compute + GPU');if(HAS.k8s)decal('KUBERNETES',-8.4,5.4+KS,4.6,'kubectl · API server · nodes');
 {const rm=SVRUNS.find(r=>r.pl==='mgmt'),rn=SVRUNS.find(r=>r.pl==='mon');
  if(rm)decal('SIMULATED',(SVCX(rm.start)+SVCX(rm.end))/2-.4,11.25+DZ,3.4,'mocks you can break');
  if(rn)decal('MONITORING',(SVCX(rn.start)+SVCX(rn.end))/2-.2,11.25+DZ,3.6,'telemetry stack')}
 {const dv=canvasTex(512,32,(g,W,H)=>{for(let x=0;x<W;x+=64){g.fillStyle='#ffffff';g.fillRect(x,4,40,H-8)}});dv.wrapS=THREE.RepeatWrapping;dv.repeat.set(14,1);const dm=new THREE.MeshBasicMaterial({map:dv,transparent:true,opacity:.35,color:0x9aa3b5,depthWrite:false,toneMapped:false});
  const d=flat(26.5,.16,dm,.014);d.position.set(-1.1,.014,1.9+KS);d.visible=HAS.k8s;scene.add(d);DIVM=dm}
 lane(-13.6,-10.4,12.2,1.4,HEX.control,.03);if(HAS.k8s)lane(-13.6,2.4+KS,4.2,5.7+KS,HEX.k8s,.05);SVRUNS.forEach(r=>lane(SVCX(r.start)-1.45,8.5+DZ,SVCX(r.end)+1.45,11.6+DZ,HEX[r.pl],r.pl==='control'?.03:.04,1));lane(-20,-8.2,-14.6,5.2,HEX.accent,.045);
 /* low half-walls on the two far sides, with signage and a lit trim */
 const wall=(side)=>{const g=new THREE.Group();scene.add(g);const L=side==='z'?42:26,W=rbox(L,1.6,.36,MAT.wall,.08);W.position.y=.8;g.add(W);
  const trim=box(L-.6,.04,.05,glow(HEX.accent,1.3));trim.castShadow=false;trim.position.set(0,1.62,.16);g.add(trim);
  const sign=new THREE.Mesh(new THREE.PlaneGeometry(10,1),new THREE.MeshBasicMaterial({map:canvasTex(1024,102,(c,w,h)=>{c.fillStyle='rgba(0,0,0,0)';c.clearRect(0,0,w,h);c.fillStyle='rgba(220,226,235,.55)';c.font='600 56px "Inter", sans-serif';c.textBaseline='middle';c.fillText(side==='z'?'WORKBENCH · CLUSTER A':'SLURM · KUBERNETES · SERVICES',10,h/2)}),transparent:true,depthWrite:false}));
  sign.position.set(side==='z'?-10:-4,.85,.185);g.add(sign);SIGNS.push({m:sign.material,studio:sign.material.map,text:side==='z'?'WORKBENCH · CLUSTER A':'SLURM · KUBERNETES · SERVICES'});
  if(side==='z')g.position.set(-1,0,-12.2);else{g.position.set(-22.2,0,1);g.rotation.y=Math.PI/2}WALLS.push({g,side})};
 wall('z');wall('x');
 const sh=flat(200,200,new THREE.ShadowMaterial({opacity:.35}),-.9);sh.receiveShadow=true;scene.add(sh)}

/* a server: faceplate with drive bays, handles, status strip, activity LEDs, GPU bars */
const SCREENS=[];
function server(n,W,D,uh){const g=new THREE.Group(),fw=W-.42;const body=rbox(fw,uh-.08,D-.5,MAT.srv,.04,2);g.add(body);const fz=(D-.5)/2+.004;
 const face=new THREE.Mesh(new THREE.PlaneGeometry(fw-.24,uh-.2),new THREE.MeshStandardMaterial({map:faceplate(n.id,n.gpus?'gpu':'cpu'),roughness:.45,metalness:.5}));face.position.set(0,0,fz);g.add(face);
 [-1,1].forEach(s=>{const hd=rbox(.06,uh*.62,.08,MAT.handle,.02,2);hd.position.set(s*(fw/2-.04),0,fz+.04);g.add(hd)});
 const jobM=new THREE.MeshBasicMaterial({color:0xffffff,toneMapped:false});const jb=box(fw-.3,.07,.03,jobM);jb.castShadow=false;jb.position.set(0,uh/2-.13,fz+.03);jb.visible=false;g.add(jb);
 const stripM=glow(HEX.ok,1.8);const strip=box(.05,uh*.56,.02,stripM);strip.castShadow=false;strip.position.set(-fw/2+.17,0,fz+.012);g.add(strip);
 const leds=[0,1,2].map(i=>{const m=glow(i===0?HEX[n.k==='k8s'?'k8s':n.k]:HEX.accent,1.6);const l=box(.055,.055,.02,m);l.castShadow=false;l.position.set(fw/2-.22-i*.12,uh*.24,fz+.012);g.add(l);return m});
 let bars=null;if(n.gpus){bars=Array.from({length:n.gpus},(_,i)=>{const m=glow(HEX.gpu,1);const b=box(.09,uh*.44,.02,m);b.castShadow=false;b.position.set(-fw*.16+i*.15,-uh*.06,fz+.012);g.add(b);return m})}
 const sc=document.createElement('canvas');sc.width=768;sc.height=Math.round(768*(uh-.2)/(fw-.24));const st=new THREE.CanvasTexture(sc);st.colorSpace=THREE.SRGBColorSpace;st.anisotropy=8;
 const sm=new THREE.Mesh(new THREE.PlaneGeometry(fw-.24,uh-.2),new THREE.MeshBasicMaterial({map:st,transparent:true,opacity:0,toneMapped:false,depthWrite:false}));sm.position.set(0,0,fz+.035);sm.raycast=()=>{};sm.visible=false;g.add(sm);SCREENS.push({n,c:sc,t:st,m:sm});
 return{g,stripM,leds,bars,body,jobM,jb}}
function fan(){const g=new THREE.Group();const ring=new THREE.Mesh(new THREE.TorusGeometry(.42,.05,10,40),MAT.handle);ring.rotation.x=Math.PI/2;g.add(ring);
 const rot=new THREE.Group();for(let i=0;i<5;i++){const b=box(.36,.02,.11,MAT.cabDark);b.position.x=.17;const p=new THREE.Group();p.rotation.y=i*Math.PI*2/5;b.rotation.x=.4;p.add(b);rot.add(p)}g.add(rot);
 const hub=new THREE.Mesh(new THREE.CylinderGeometry(.09,.09,.05,16),MAT.handle);g.add(hub);FANS.push({rot,speed:1});return FANS[FANS.length-1]}
/* a rack: brushed cabinet, glass door, servers, perforated blanks, fans on top, lit plinth, data panel above */
function rack(id,x,z,list,uh,label,hk){const W=3.4,D=2.6,H=6.4;const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);
 {const ringM=new THREE.MeshBasicMaterial({color:HEX.ok,transparent:true,opacity:0,toneMapped:false,depthWrite:false,side:THREE.DoubleSide});const ring=new THREE.Mesh(new THREE.RingGeometry(2.55,2.75,56),ringM);ring.rotation.x=-Math.PI/2;ring.position.y=.02;ring.raycast=()=>{};g.add(ring);RRING[id]={ringM,ring}}
 const plinth=rbox(W+.1,.26,D+.1,MAT.dark,.06,2);plinth.position.y=.13;g.add(plinth);
 const under=box(W-.2,.03,.03,glow(HEX[hk],1.6));under.castShadow=false;under.position.set(0,.06,D/2+.06);g.add(under);
 const side=sx=>{const s=rbox(.12,H-.26,D,MAT.cab,.04,2);s.position.set(sx,.26+(H-.26)/2,0);g.add(s)};side(-W/2+.06);side(W/2-.06);
 const top=rbox(W,.14,D,MAT.cab,.05,2);top.position.set(0,H-.07,0);g.add(top);
 const back=box(W-.2,H-.4,.06,MAT.cabDark);back.position.set(0,.26+(H-.4)/2,-D/2+.05);g.add(back);
 /* stack servers from the bottom, fill the rest with perforated blank panels */
 let y=.4;const objs=[];list.forEach(n=>{const s=server(n,W,D,uh);s.g.position.set(0,y+uh/2,.02);g.add(s.g);objs.push([n,s,y]);y+=uh});
 const rest=H-.3-y;if(rest>.2){const bl=box(W-.44,rest-.06,.04,MAT.mesh);MAT.mesh.map.repeat.set(3,3);bl.position.set(0,y+rest/2,D/2-.27);g.add(bl)}
 /* glass door in a thin frame */
 const dz=D/2+.04;const frame=[[0,H-.22,W-.1,.08],[0,.36,W-.1,.08]];frame.forEach(([fx,fy,fw,fh])=>{const f=box(fw,fh,.06,MAT.cab);f.position.set(fx,fy,dz);g.add(f)});
 [-1,1].forEach(s=>{const f=box(.08,H-.6,.06,MAT.cab);f.position.set(s*(W/2-.09),.36+(H-.6)/2,dz);g.add(f)});
 const glass=new THREE.Mesh(new THREE.PlaneGeometry(W-.26,H-.66),MAT.glass);glass.position.set(0,.36+(H-.6)/2,dz+.005);glass.renderOrder=2;g.add(glass);
 const handle=rbox(.06,1.1,.08,MAT.handle,.02,2);handle.position.set(W/2-.32,H*.55,dz+.07);g.add(handle);
 /* two fans on top, spinning with load */
 const fans=[-0.8,0.8].map(fx=>{const f=fan();f.rot.parent.position.set(fx,H+.03,0);g.add(f.rot.parent);return f});
 const heat=flat(6.5,5.6,new THREE.MeshBasicMaterial({map:GLOWR,color:0x3366ff,transparent:true,opacity:.0,blending:THREE.AdditiveBlending,depthWrite:false,toneMapped:false}),.03);heat.position.set(x,0,z+.3);scene.add(heat);HEATS.push({mesh:heat,k:hk});
 blob(x+.25,z+.3,W*1.9,D*1.9,.9);
 const pool=reg('pool-'+id,g,{kind:'pool',anchor:new THREE.Vector3(x,H+.55,z),fp:[W,D],label,top:H,fans});
 objs.forEach(([n,s,yy])=>{const o=reg('n-'+n.id,s.g,{kind:'node',n,anchor:new THREE.Vector3(x+W/2+.12,yy+uh/2,z+D/2+.05),anchorL:new THREE.Vector3(x-W/2-.12,yy+uh/2,z+D/2+.05),fp:[W,D*.5],side:true,...s});o.beacon=beacon(x,z,H+.1)});
 PANELS.push(dataPanel(id,x,z,H))}
/* a floating data panel above each rack: temperature and load at a glance */
function dataPanel(id,x,z,H){const c=document.createElement('canvas');c.width=512;c.height=176;const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;
 const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:t,transparent:true,depthWrite:false,toneMapped:false}));sp.scale.set(3.9,1.34,1);sp.position.set(x,H+2.1,z);sp.material.opacity=0;scene.add(sp);
 const hist=Array(40).fill(0);return{id,c,t,sp,hist}}
function drawScreens(){const TN=isLight();for(const S of SCREENS){const n=S.n,g=S.c.getContext('2d'),w=S.c.width,h=S.c.height,st=nodeSt(n);g.clearRect(0,0,w,h);
  const pad=Math.min(w,h)*.08,R=Math.min(w,h)*.12;g.fillStyle=TN?'#fffdf8':'rgba(10,12,16,.93)';g.beginPath();g.roundRect(4,4,w-8,h-8,R);g.fill();g.lineWidth=Math.max(4,h*.025);g.strokeStyle=TN?'#241c3a':(st==='ok'?'rgba(111,240,222,.55)':st==='bad'?'#ff5b5b':'#ffc04d');g.stroke();
  const rows=n.gu?4:3,lh=(h-pad*2)/(rows+.4),fs=Math.min(lh*.62,w*.075),fg=TN?'#241c3a':'#eef0f3',dim=TN?'#6b6390':'#8a8b95';let y=pad+lh*.85;
  g.textBaseline='alphabetic';g.font=`700 ${fs*1.15}px "Inter",sans-serif`;g.fillStyle=fg;g.textAlign='left';g.fillText(n.id,pad*1.4,y);
  const tc=n.temp>=80?'#ff4d6a':n.temp>=65?'#f5a000':(TN?'#13a06e':'#3fe0a1');g.font=`700 ${fs*1.15}px "JetBrains Mono",monospace`;g.fillStyle=n.power?tc:dim;g.textAlign='right';g.fillText(n.power?Math.round(n.temp)+'°C':'off',w-pad*1.4,y);g.textAlign='left';
  const bar=(lab,v,c)=>{y+=lh;g.font=`600 ${fs*.8}px "Inter",sans-serif`;g.fillStyle=dim;g.fillText(lab,pad*1.4,y);const bx=pad*1.4+fs*2.2,bw=w-bx-pad*1.4-fs*2.6,bh=fs*.55,by=y-fs*.5;
   g.fillStyle=TN?'#efe8fb':'rgba(255,255,255,.12)';g.beginPath();g.roundRect(bx,by,bw,bh,bh/2);g.fill();g.fillStyle=c;g.beginPath();g.roundRect(bx,by,Math.max(bh,bw*v/100),bh,bh/2);g.fill();if(TN){g.lineWidth=3;g.strokeStyle='#241c3a';g.beginPath();g.roundRect(bx,by,bw,bh,bh/2);g.stroke()}
   g.font=`600 ${fs*.8}px "JetBrains Mono",monospace`;g.fillStyle=fg;g.textAlign='right';g.fillText(Math.round(v)+'%',w-pad*1.4,y);g.textAlign='left'};
  bar('cpu',n.power?n.cpu:0,'#5b8cff');if(n.gu)bar('gpu',n.power?sum(n.gu)/n.gu.length:0,'#a66bff');
  y+=lh;g.font=`600 ${fs*.8}px "Inter",sans-serif`;g.fillStyle=dim;g.fillText('job',pad*1.4,y);g.fillStyle=fg;let jt=!n.power?'powered off':n.jobs.length?n.jobs[0].n+' · '+n.jobs[0].u:slurmSt(n);g.fillText(jt,pad*1.4+fs*2.2,y);S.t.needsUpdate=true}}
function drawPanels(){drawScreens();for(const P of PANELS){const l=NODES.filter(n=>n.k===P.id),on=l.filter(n=>n.power),load=on.length?sum(on.map(n=>n.gu?sum(n.gu)/n.gu.length:n.cpu))/on.length:0,tmax=Math.max(...l.map(n=>n.power?n.temp:0)),bad=l.filter(n=>nodeSt(n)!=='ok').length;
 P.hist.shift();P.hist.push(load);const g=P.c.getContext('2d'),w=512,h=176;g.clearRect(0,0,w,h);
 const TN=isLight(),FG=TN?'#241c3a':'#eef0f3';if(TN){g.fillStyle='#241c3a';g.beginPath();g.roundRect(12,12,w-16,h-16,22);g.fill();g.fillStyle='#fffdf8';g.beginPath();g.roundRect(4,4,w-16,h-16,22);g.fill();g.strokeStyle='#241c3a';g.lineWidth=5;g.stroke()}else{g.fillStyle='rgba(14,16,20,.78)';g.beginPath();g.roundRect(4,4,w-8,h-8,18);g.fill();g.strokeStyle='rgba(255,255,255,.12)';g.lineWidth=2;g.stroke()}
 const col='#'+new THREE.Color(HEX[P.id==='k8s'?'k8s':P.id]).getHexString();g.fillStyle=col;g.fillRect(24,26,6,30);
 g.fillStyle=FG;g.font='700 30px "Inter", sans-serif';g.fillText(OBJ['pool-'+P.id].label,42,52);
 g.fillStyle=bad?(TN?'#e08a00':'#ffc04d'):(TN?'#14a874':'#3fe0a1');g.font='600 26px "JetBrains Mono", monospace';g.textAlign='right';g.fillText(bad?`${bad} need attention`:'all healthy',w-24,52);g.textAlign='left';
 g.fillStyle=TN?'#6b6390':'#8a8b95';g.font='600 22px "Inter", sans-serif';g.fillText('load',26,98);g.fillText('hottest',26,142);
 g.fillStyle=FG;g.font='700 30px "JetBrains Mono", monospace';g.fillText(Math.round(load)+'%',110,100);g.fillStyle=tmax>75?'#e8304f':tmax>60?'#e08a00':FG;g.fillText(Math.round(tmax)+'°C',110,144);
 g.strokeStyle=col;g.lineWidth=3;g.beginPath();P.hist.forEach((v,i)=>{const xx=250+i*6.2,yy=150-v/100*80;i?g.lineTo(xx,yy):g.moveTo(xx,yy)});g.stroke();P.t.needsUpdate=true}}
/* appliances: brushed bodies on a dark plinth, each with its own shape and a lit edge */
function appliance(id,x,z,shape,hex,tag){const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);let topY=1,fp=[2.4,1.8];const lightM=glow(hex,1.5);
 const plinth=(w,d)=>{const p=rbox(w+.2,.12,d+.2,MAT.dark,.05,2);p.position.y=.06;g.add(p)};
 if(shape==='tower'){plinth(2,2);const b=rbox(2,2.8,2,MAT.app,.12);b.position.y=1.52;g.add(b);for(let i=0;i<4;i++){const s=box(.06,1.9,.02,lightM);s.castShadow=false;s.position.set(-.54+i*.36,1.6,1.012);g.add(s)}topY=2.92;fp=[2,2]}
 else if(shape==='db'){plinth(2,2);for(let i=0;i<3;i++){const c=new THREE.Mesh(new THREE.CylinderGeometry(.95,.95,.5,48),MAT.app);c.castShadow=c.receiveShadow=true;c.position.y=.42+i*.66;g.add(c);const r=new THREE.Mesh(new THREE.TorusGeometry(.952,.025,8,72),lightM);r.rotation.x=Math.PI/2;r.position.y=.42+i*.66+.27;g.add(r)}topY=2.1;fp=[2,2]}
 else if(shape==='hex'){plinth(2.2,2.2);const c=new THREE.Mesh(new THREE.CylinderGeometry(1.15,1.15,1.5,6),MAT.app);c.castShadow=c.receiveShadow=true;c.position.y=.87;g.add(c);const t=new THREE.Mesh(new THREE.CylinderGeometry(.8,.8,.05,6),lightM);t.position.y=1.63;g.add(t);topY=1.65;fp=[2.3,2.3]}
 else if(shape==='arch'){plinth(2.4,.7);[-1,1].forEach(sx=>{const p=rbox(.44,2.4,.7,MAT.app,.08);p.position.set(sx*.95,1.32,0);g.add(p)});const l=rbox(2.4,.42,.7,MAT.app,.08);l.position.y=2.68;g.add(l);
  const portal=new THREE.Mesh(new THREE.PlaneGeometry(1.46,2.28),new THREE.MeshBasicMaterial({color:new THREE.Color(hex).multiplyScalar(.9),transparent:true,opacity:.2,side:THREE.DoubleSide,toneMapped:false,depthWrite:false,blending:THREE.AdditiveBlending}));portal.position.y=1.26;g.add(portal);
  const e=box(2.1,.04,.04,lightM);e.castShadow=false;e.position.set(0,2.46,.36);g.add(e);topY=2.9;fp=[2.4,.8]}
 else if(shape==='term'){plinth(2.4,1.8);const b=rbox(2.4,1.1,1.8,MAT.app,.12);b.position.y=.67;g.add(b);const scr=new THREE.Mesh(new THREE.PlaneGeometry(1.7,.6),glow(hex,.8));scr.position.set(0,.7,.905);g.add(scr);topY=1.22}
 else if(shape==='post'){plinth(1.6,1.6);const b=rbox(.9,2.3,.9,MAT.app,.1);b.position.y=1.27;g.add(b);const arm=rbox(1.5,.42,.22,MAT.app,.06);arm.position.set(.45,2.1,0);g.add(arm);const s=box(.04,1.6,.02,lightM);s.castShadow=false;s.position.set(0,1.2,.46);g.add(s);topY=2.45;fp=[1.6,1.6]}
 else if(shape==='laptop'){plinth(2.2,1.7);const base=rbox(1.9,.14,1.3,MAT.app,.05);base.position.set(0,.2,.1);g.add(base);const lid=new THREE.Group();lid.position.set(0,.27,-.52);lid.rotation.x=-.32;g.add(lid);const L=rbox(1.9,1.2,.08,MAT.app,.05);L.position.y=.6;lid.add(L);
  const sc=new THREE.Mesh(new THREE.PlaneGeometry(1.7,1.02),new THREE.MeshBasicMaterial({map:iconTex('wheel',hex),toneMapped:false}));sc.position.set(0,.6,.045);lid.add(sc);topY=1.45;fp=[2.2,1.7]}
 else if(shape==='svc'){plinth(2.3,1.5);const b=rbox(2.1,1.45,1.3,MAT.app,.12);b.position.y=.86;g.add(b);
  const S=SV.find(v=>v.id===id),np=namePlate(ICON[id]||'chip',S?S.n:tag,S&&S.real?'real · '+S.tag:'simulated · '+S.tag,hex),pm=new THREE.MeshBasicMaterial({map:np,toneMapped:false});
  const f=new THREE.Mesh(new THREE.PlaneGeometry(1.9,.74),pm);f.position.set(0,.98,.656);f.raycast=()=>{};g.add(f);const f2=f.clone();f2.position.set(1.056,.98,0);f2.rotation.y=Math.PI/2;f2.scale.x=1.2/1.9;g.add(f2);
  const s=box(1.9,.05,.035,lightM);s.castShadow=false;s.position.set(0,.3,.66);g.add(s);topY=1.6;fp=[2.3,1.5]}
 else if(shape==='low'){plinth(1.9,1.5);const b=rbox(1.9,.75,1.5,MAT.app,.1);b.position.y=.5;g.add(b);const s=box(1.4,.035,.04,lightM);s.castShadow=false;s.position.set(0,.62,.76);g.add(s);topY=.87;fp=[1.9,1.5]}
 else{plinth(2.7,1.9);const b=rbox(2.7,.72,1.9,MAT.app,.14);b.position.y=.48;g.add(b);
  const tx=plate(tag,hex);const p=flat(2.1,1.2,new THREE.MeshStandardMaterial({map:tx,emissive:0xffffff,emissiveMap:tx,emissiveIntensity:.85,roughness:.35,metalness:.3}),.845);g.add(p);
  const s=box(2.2,.04,.035,lightM);s.castShadow=false;s.position.set(0,.48,.96);g.add(s);topY=.85;fp=[2.7,1.9]}
 /* an icon on the front and the side, so each part says what it is from any angle */
 if(ICON[id]&&shape!=='svc'&&shape!=='laptop'){const bs=shape==='post'?.62:.78,hy={tower:2.4,db:2.25,hex:1.66,arch:2.68,term:.72,post:1.75}[shape]||.8,fz={tower:1.01,db:.97,hex:0,arch:.36,term:.91,post:.461}[shape]??.9,fx={tower:1.01,db:.97,hex:0,arch:1.18,term:1.21,post:.461}[shape]??.9;
  if(shape==='hex')badge(g,ICON[id],hex,1.1,new THREE.Vector3(0,1.66,0),0,-Math.PI/2);else{badge(g,ICON[id],hex,bs,new THREE.Vector3(shape==='term'?-.7:0,hy,fz+.005));badge(g,ICON[id],hex,bs,new THREE.Vector3(fx+.005,hy,0),Math.PI/2)}}
 /* status ring on the floor under the part */
 const ringM=new THREE.MeshBasicMaterial({color:HEX.ok,transparent:true,opacity:.0,toneMapped:false,depthWrite:false,side:THREE.DoubleSide});const ring=new THREE.Mesh(new THREE.RingGeometry(Math.max(fp[0],fp[1])*.62,Math.max(fp[0],fp[1])*.62+.16,48),ringM);ring.rotation.x=-Math.PI/2;ring.position.y=.02;ring.raycast=()=>{};g.add(ring);
 const stM=glow(HEX.ok,2);const led=new THREE.Mesh(new THREE.SphereGeometry(.08,16,12),stM);led.position.set(fp[0]/2-.25,topY+.02,fp[1]/2-.25);g.add(led);
 blob(x+.2,z+.25,fp[0]*1.9,fp[1]*1.9,.85);return{g,topY,fp,lightM,stM,ringM,ring}}
/* beacons: a slim column of light that fades upward, with a ring where it meets the part */
function beacon(x,z,h){const g=new THREE.Group();g.position.set(x,h,z);
 const m=new THREE.MeshBasicMaterial({color:new THREE.Color(HEX.bad).multiplyScalar(2),transparent:true,opacity:.9,toneMapped:false,depthWrite:false,map:FADE});
 const core=new THREE.Mesh(new THREE.CylinderGeometry(.035,.035,6.5,8,1,true),m);core.position.y=3.25;g.add(core);
 const hm=new THREE.MeshBasicMaterial({color:new THREE.Color(HEX.bad),transparent:true,opacity:.16,toneMapped:false,depthWrite:false,side:THREE.DoubleSide,blending:THREE.AdditiveBlending,map:FADE});
 const halo=new THREE.Mesh(new THREE.CylinderGeometry(.3,.3,6.5,24,1,true),hm);halo.position.y=3.25;g.add(halo);
 const rg=new THREE.Mesh(new THREE.RingGeometry(.5,.56,48),new THREE.MeshBasicMaterial({color:new THREE.Color(HEX.bad).multiplyScalar(2),toneMapped:false,transparent:true,side:THREE.DoubleSide}));rg.rotation.x=-Math.PI/2;rg.position.y=.03;g.add(rg);
 g.visible=false;scene.add(g);return{g,m,hm,rg}}

/* place everything */

const FIT=(k,u)=>{const l=NODES.filter(n=>n.k===k);return[l,Math.min(u,(6.4-.9)/Math.max(1,l.length))]};
if(HAS.cpu)rack('cpu',3.8,-7,...FIT('cpu',.95),'CPU nodes','cpu');
if(HAS.gpu)rack('gpu',GX,-7,...FIT('gpu',1.8),'GPU nodes','gpu');
if(HAS.k8s)rack('k8s',1.8,KZ,...FIT('k8s',.8),'Kubernetes nodes','k8s');
const LPOS=loginPositions(LOGINS.length);
LOGINS.forEach((lg,i)=>{const p=LPOS[i],a=appliance(lg.name,p.x,p.z,'term',HEX.access);
 if(p.scale&&p.scale<1)a.g.scale.setScalar(p.scale);
 reg(lg.name,a.g,{kind:'acc',a:AC[lg.name],anchor:new THREE.Vector3(p.x,a.topY*(p.scale||1)+.3,p.z),fp:a.fp,...a,beacon:beacon(p.x,p.z,a.topY*(p.scale||1))})});
const APL=[['teleport',-10.6,-3.5,'arch','access'],['jump',-10.6,0,'post','access'],['kubectl',-10.6,KZ,'laptop','k8s'],['ctld',-3.8,-7,'tower','control'],['dbd',-3.8,-3.2,'db','control'],['apisrv',-3.8,KZ,'hex','k8s']];
APL.filter(([id])=>ACHAS(id)).forEach(([id,x,z,shape,pl])=>{const a=appliance(id,x,z,shape,HEX[pl]);reg(id,a.g,{kind:'acc',a:AC[id],anchor:new THREE.Vector3(x,a.topY+.3,z),fp:a.fp,...a,beacon:beacon(x,z,a.topY)})});
SV.forEach((s,i)=>{const x=SVCX(i),z=10+DZ;const a=appliance(s.id,x,z,'svc',HEX[s.pl],s.tag);reg('s-'+s.id,a.g,{kind:'svc',s,anchor:new THREE.Vector3(x,a.topY+.3,z),fp:a.fp,...a,beacon:beacon(x,z,a.topY)})});
/* clients: four desks with screens on a lit pad */
{const g=new THREE.Group();g.position.set(-17.3,0,-1.5);scene.add(g);const pad=rbox(4.2,.14,12.6,MAT.dark,.08);pad.position.y=.07;g.add(pad);
 const edge=box(4,.025,.03,glow(HEX.accent,1.4));edge.castShadow=false;edge.position.set(0,.15,6.31);g.add(edge);
 /* four client stations, each a different device with a live screen */
 const scrMesh=(w,h,cw)=>{const c=document.createElement('canvas');c.width=cw;c.height=Math.round(cw*h/w);const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=8;const m=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({map:t,toneMapped:false}));CSCR.push({c,t,kind:null});return[m,CSCR[CSCR.length-1]]};
 const monitor=(d,w,h,x,ry,kind)=>{const m=new THREE.Group();m.position.set(x,0,0);m.rotation.y=ry;d.add(m);
  const base=rbox(.5,.04,.34,MAT.cabDark,.02);base.position.set(0,.68,-.25);m.add(base);const neck=rbox(.07,.42,.07,MAT.cabDark,.02);neck.position.set(0,.9,-.3);m.add(neck);
  const bez=rbox(w+.08,h+.08,.05,MAT.cabDark,.03);bez.position.set(0,1.1+h/2,-.32);bez.rotation.x=-.08;m.add(bez);const [sm,S]=scrMesh(w,h,512);S.kind=kind;sm.position.set(0,1.1+h/2,-.293);sm.rotation.x=-.08;m.add(sm);return m};
 const laptop=(d,x,kind)=>{const l=new THREE.Group();l.position.set(x,.66,.05);d.add(l);const b=rbox(1,.04,.66,MAT.cabDark,.02);b.position.y=.02;l.add(b);const kb=box(.86,.006,.3,MAT.dark);kb.position.set(0,.045,.08);l.add(kb);
  const lid=new THREE.Group();lid.position.set(0,.04,-.32);lid.rotation.x=-.28;l.add(lid);const lb=rbox(1,.64,.03,MAT.cabDark,.02);lb.position.y=.32;lid.add(lb);const [sm,S]=scrMesh(.9,.56,512);S.kind=kind;sm.position.set(0,.32,.017);lid.add(sm);return l};
 const kbd=(d,x)=>{const k=rbox(.8,.03,.26,MAT.dark,.015);k.position.set(x,.68,.2);d.add(k);const mo=rbox(.1,.04,.16,MAT.dark,.03);mo.position.set(x+.6,.68,.22);d.add(mo)};
 const mug=(d,x,z,hex)=>{const c=new THREE.Mesh(new THREE.CylinderGeometry(.07,.06,.16,20),glow(hex,.9));c.position.set(x,.74,z);d.add(c)};
 const chair=(d)=>{const c=new THREE.Group();c.position.set(0,0,1.05);d.add(c);const seat=rbox(.62,.08,.58,MAT.dark,.04);seat.position.y=.5;c.add(seat);const back=rbox(.62,.66,.08,MAT.dark,.04);back.position.set(0,.88,.27);back.rotation.x=.12;c.add(back);const post=box(.07,.42,.07,MAT.cabDark);post.position.y=.26;c.add(post);const st=rbox(.5,.04,.5,MAT.cabDark,.02);st.position.y=.04;c.add(st)};
 const ST4=[{t:'Monitoring app',build:d=>{monitor(d,1.05,.62,-.56,.22,'dash');monitor(d,1.05,.62,.56,-.22,'nodes');kbd(d,0);mug(d,-1.02,.3,HEX.warn)}},
  {t:'Prometheus',build:d=>{monitor(d,1.7,.86,0,0,'prom');kbd(d,-.1);mug(d,.95,.25,HEX.accent)}},
  {t:'curl · scripts',build:d=>{laptop(d,-.1,'curl');const lamp=new THREE.Group();lamp.position.set(.85,.66,-.25);d.add(lamp);const p=box(.04,.5,.04,MAT.cabDark);p.position.y=.25;lamp.add(p);const sh=new THREE.Mesh(new THREE.ConeGeometry(.14,.16,20,1,true),glow(HEX.warn,1.2));sh.position.set(-.08,.52,0);sh.rotation.z=.6;lamp.add(sh)}},
  {t:'You: ssh · tsh',build:d=>{laptop(d,-.45,'you');monitor(d,.95,.56,.55,-.15,'sinfo');mug(d,-1.05,.28,HEX.bad)}}];
 ST4.forEach((o,i)=>{const d=new THREE.Group();d.position.set(0,.14,-4.8+i*3.2);d.rotation.y=Math.PI/4;d.scale.setScalar(1.22);
  const desk=rbox(2.5,.07,1.1,MAT.app,.03);desk.position.y=.62;d.add(desk);[-1,1].forEach(sx=>{const leg=box(.06,.6,.9,MAT.cabDark);leg.position.set(sx*1.15,.31,0);d.add(leg)});
  o.build(d);chair(d);g.add(d);reg('client-'+i,d,{kind:'client',name:o.t,anchor:new THREE.Vector3(-17.3,2.75,-1.5-4.8+i*3.2),fp:[2.4,1.3]})});
 blob(-17,-1.2,7,15,.7)}

/* ---------- client screens: a dashboard, the node wall, a Prometheus graph, a curl terminal, your ssh session ---------- */
const PH=Array(60).fill(0);let CT=0;
const YOU=[['$ ','tsh login --proxy=localhost:3080 --user=alice'],['','> Logged in as: alice'],['$ ','ssh -J alice@10.141.255.254 alice@10.141.0.1'],['','alice@cn001:~$ squeue --me'],['$ ','sbatch train.sh'],['','Submitted batch job 4219']];
function paintClients(){CT++;const tot=sum(SV.map(s=>sum(s.b)));if(CT===1)PH.fill(tot);PH.shift();PH.push(tot);
 for(const S of CSCR){const g=S.c.getContext('2d'),w=S.c.width,h=S.c.height;g.fillStyle='#0b0e14';g.fillRect(0,0,w,h);g.textBaseline='middle';
  if(S.kind==='dash'){g.fillStyle='#141a24';g.fillRect(0,0,w,34);g.fillStyle='#5fe3d1';g.font='700 18px "Inter",sans-serif';g.fillText('workbench · overview',12,18);
   const tiles=[['nodes',NODES.filter(n=>nodeSt(n)==='ok').length+'/'+NODES.length,NODES.some(n=>nodeSt(n)!=='ok')?'#ffc04d':'#3fe0a1'],['services',SV.filter(s=>!s.mode).length+'/'+SV.length,SV.some(s=>s.mode)?'#ff5b5b':'#3fe0a1'],['req/min',String(tot),'#7aa7ff']];
   tiles.forEach(([l,v,c],k)=>{const x=10+k*(w-20)/3,tw=(w-20)/3-8;g.fillStyle='#161d29';g.fillRect(x,44,tw,78);g.fillStyle=c;g.fillRect(x,44,tw,4);g.fillStyle='#8a93a6';g.font='15px "Inter",sans-serif';g.fillText(l,x+10,64);g.fillStyle='#eef0f3';g.font='700 30px "JetBrains Mono",monospace';g.fillText(v,x+10,100)});
   g.strokeStyle='#5fe3d1';g.lineWidth=3;g.beginPath();const mx=Math.max(1,...PH);PH.forEach((v,k)=>{const x=12+k*(w-24)/59,y=h-14-v/mx*(h-150);k?g.lineTo(x,y):g.moveTo(x,y)});g.stroke();g.lineTo(w-12,h-14);g.lineTo(12,h-14);g.fillStyle='rgba(95,227,209,.12)';g.fill()}
  else if(S.kind==='nodes'){g.fillStyle='#eef0f3';g.font='700 18px "Inter",sans-serif';g.fillText('nodes · temperature',12,20);const cols=4,cw=(w-20)/cols,chh=(h-44)/Math.ceil(NODES.length/cols);
   NODES.forEach((n,k)=>{const st=nodeSt(n),x=10+(k%cols)*cw,y=36+Math.floor(k/cols)*chh;g.fillStyle=st==='ok'?'#123326':st==='warn'?'#3a2d10':st==='bad'?'#3d1418':'#1c1f26';g.fillRect(x,y,cw-6,chh-6);
    g.fillStyle=st==='ok'?'#3fe0a1':st==='warn'?'#ffc04d':st==='bad'?'#ff5b5b':'#666';g.fillRect(x,y,4,chh-6);g.fillStyle='#eef0f3';g.font='600 15px "Inter",sans-serif';g.fillText(n.id,x+10,y+chh*.3);g.font='700 20px "JetBrains Mono",monospace';g.fillText(n.power?Math.round(n.temp)+'°':'off',x+10,y+chh*.65)})}
  else if(S.kind==='prom'){g.fillStyle='#e6522c';g.fillRect(0,0,w,30);g.fillStyle='#fff';g.font='700 17px "Inter",sans-serif';g.fillText('Prometheus',12,16);g.fillStyle='#141a24';g.fillRect(10,38,w-20,30);g.fillStyle='#c8d1e0';g.font='15px "JetBrains Mono",monospace';g.fillText('sum(rate(http_requests_total[1m]))',18,54);
   g.strokeStyle='#232b38';g.lineWidth=1;for(let k=0;k<5;k++){const y=84+k*(h-100)/4;g.beginPath();g.moveTo(10,y);g.lineTo(w-10,y);g.stroke()}
   const mx=Math.max(1,...PH)*1.15;g.strokeStyle='#e6522c';g.lineWidth=3;g.beginPath();PH.forEach((v,k)=>{const x=10+k*(w-20)/59,y=h-16-v/mx*(h-100);k?g.lineTo(x,y):g.moveTo(x,y)});g.stroke();
   const e=sum(SV.map(s=>sum(s.eb)));g.fillStyle=e?'#ff5b5b':'#3fe0a1';g.font='700 15px "JetBrains Mono",monospace';g.textAlign='right';g.fillText(e?e+' errors':'0 errors',w-14,54);g.textAlign='left'}
  else if(S.kind==='curl'){g.font='15px "JetBrains Mono",monospace';const L=ST.feed.slice(0,9).reverse();L.forEach((f,k)=>{const y=18+k*(h-20)/9;g.fillStyle='#5fe3d1';g.fillText('$',10,y);g.fillStyle='#c8d1e0';g.fillText(('curl '+f.path.replace(/^GET /,'')).slice(0,34),26,y);g.fillStyle=f.e?'#ff5b5b':'#3fe0a1';g.textAlign='right';g.fillText(String(f.code),w-10,y);g.textAlign='left'});
   if(CT%2)g.fillRect(26,h-12,10,4)}
  else if(S.kind==='you'){g.font='15px "JetBrains Mono",monospace';const step=Math.floor(CT/3)%(YOU.length+4);YOU.slice(0,Math.min(YOU.length,step+1)).forEach(([p,t],k)=>{const y=20+k*26;const full=k<step,txt=full?t:t.slice(0,(CT%3+1)*Math.ceil(t.length/3));g.fillStyle='#3fe0a1';g.fillText(p,10,y);g.fillStyle=p?'#eef0f3':'#8a93a6';g.fillText(txt.slice(0,46),p?28:10,y)});if(CT%2){g.fillStyle='#eef0f3';g.fillRect(28,20+Math.min(YOU.length,step+1)*26-8,9,16)}}
  else if(S.kind==='sinfo'){g.font='700 16px "JetBrains Mono",monospace';g.fillStyle='#5fe3d1';g.fillText('$ sinfo -N',10,18);g.font='15px "JetBrains Mono",monospace';g.fillStyle='#8a93a6';g.fillText('NODELIST  PARTITION  STATE',10,44);
   NODES.filter(n=>n.k!=='k8s').forEach((n,k)=>{const y=68+k*22,st=slurmSt(n);g.fillStyle='#eef0f3';g.fillText(n.id.padEnd(10),10,y);g.fillText((n.gpus?'gpu':'cpu')+'*',118,y);g.fillStyle=st==='down'?'#ff5b5b':st.startsWith('drain')?'#ffc04d':st==='idle'?'#8a93a6':'#3fe0a1';g.fillText(st,228,y)})}
  S.t.needsUpdate=true}}
SI(paintClients,330);
/* ---------- cables: dark rubber with a lit fibre core; pulses with short trails ---------- */
function roundedPath(pts,r=.7,y=.055){const P=pts.map(([x,z])=>new THREE.Vector3(x,y,z)),path=new THREE.CurvePath();let cur=P[0].clone();
 for(let i=1;i<P.length;i++){const a=P[i];if(i===P.length-1){path.add(new THREE.LineCurve3(cur,a));break}
  const b=P[i+1],din=a.clone().sub(P[i-1]).normalize(),dout=b.clone().sub(a).normalize(),rr=Math.min(r,a.distanceTo(P[i-1])/2,a.distanceTo(b)/2);
  const p1=a.clone().addScaledVector(din,-rr),p2=a.clone().addScaledVector(dout,rr);if(cur.distanceTo(p1)>1e-4)path.add(new THREE.LineCurve3(cur,p1));path.add(new THREE.QuadraticBezierCurve3(p1,a.clone(),p2));cur=p2}return path}
const EDGE={};
/* measured or declared (issue 1055): with the page's feed, a cable whose graph edge nothing counts is declared wiring. Its core is dashed and dim
   and it never glows with traffic, the same words as the 2D map's dashed lines; a measured cable keeps its lit core. */
const STRIPE=canvasTex(64,4,(g,w)=>{g.fillStyle='white';g.fillRect(0,0,w*.6,4)},false);STRIPE.wrapS=THREE.RepeatWrapping;
const DECL=id=>!!(LIVEDATA&&FEED&&FEED.measured&&!FEED.measured(id));
function cable(id,pl,pts,opt={}){const path=roundedPath(pts),len=path.getLength(),decl=DECL(id);
 const gp=opt.geomPts||pts,gpath=gp===pts?path:roundedPath(gp),glen=gpath.getLength(),gseg=Math.max(6,Math.round(glen*7));
 const rub=new THREE.Mesh(new THREE.TubeGeometry(gpath,gseg,.048,8,false),MAT.rubber);rub.castShadow=rub.receiveShadow=true;scene.add(rub);
 let map=null;if(decl){map=STRIPE.clone();map.repeat.set(Math.max(2,Math.round(glen*.9)),1);map.needsUpdate=true}
 const gfpath=roundedPath(gp,.7,.145),m=new THREE.MeshBasicMaterial({color:new THREE.Color(HEX[pl]).multiplyScalar(.55),toneMapped:false,...(decl?{map,transparent:true,depthWrite:false}:{})});
 const fib=new THREE.Mesh(new THREE.TubeGeometry(gfpath,gseg,.032,6,false),m);scene.add(fib);
 const gm=new THREE.MeshBasicMaterial({color:new THREE.Color(HEX[pl]),transparent:true,opacity:0,depthWrite:false,toneMapped:false,blending:THREE.AdditiveBlending});const sleeve=new THREE.Mesh(new THREE.TubeGeometry(gfpath,gseg,.075,8,false),gm);sleeve.raycast=()=>{};scene.add(sleeve);
 const fpath=gp===pts?gfpath:roundedPath(pts,.7,.145);
 const ap=pulseArcPoints(fpath.getPointAt(0),fpath.getPointAt(1)),arc=new THREE.QuadraticBezierCurve3(new THREE.Vector3(...ap[0]),new THREE.Vector3(...ap[1]),new THREE.Vector3(...ap[2]));
 const arcMat=new THREE.MeshBasicMaterial({color:new THREE.Color(HEX[pl]),transparent:true,opacity:0,depthWrite:false,toneMapped:false,blending:THREE.AdditiveBlending});
 const arcMesh=new THREE.Mesh(new THREE.TubeGeometry(arc,28,.032,6,false),arcMat);arcMesh.raycast=()=>{};arcMesh.visible=false;scene.add(arcMesh);
 EDGE[id]={path:fpath,arc,arcMat,arcMesh,len,pl,m,base:decl?.4:.55,hot:0,gm,sleeve,rate:0,err:0,decl,dim:false}}
if(HAS.teleport)cable('c-tp','access',[[-15.1,-3.5],[-12,-3.5]]);
cable('login-ctld','control',LOGINS.length>1?[[-10.6,-7.9],[-10.6,-8.5],[-4.4,-8.5],[-4.4,-7.9]]:[[-9.3,-7],[-4.9,-7]]);
LOGINS.forEach((lg,i)=>{const p=LPOS[i];
 if(lg.mode!=='teleport')cable('c-'+lg.name,'access',i===0?[[-15.1,-7],[-11.9,-7]]:[[-15.1,-5.3],[-8.8,-5.3],[-8.8,p.z],[p.x-1.1*(p.scale||1),p.z]]);
 if(HAS.teleport&&(lg.mode!=='ssh'||(!LIVEDATA&&i===0)))cable('tp-'+lg.name,'access',i===0?[[-10.6,-4],[-10.6,-6]]:[[-9.4,-3.5],[-8.4,-3.5],[-8.4,p.z],[p.x-1.1*(p.scale||1),p.z]])});
[['c-jump','access',[[-15.1,0],[-11.7,0]]],['c-kube','k8s',[[-15.1,KZ],[-11.9,KZ]]],
 ['ctld-dbd','control',[[-3.8,-5.9],[-3.8,-4.3]]],['ctld-cpu','control',[[-2.7,-7.4],[2,-7.4]]],
 ['ctld-gpu','control',[[-3.8,-8.1],[-3.8,-9.6],[GX,-9.6],[GX,-8.4]]],['jump-cpu','access',[[-9.6,.35],[3.8,.35],[3.8,-5.6]]],['kube-api','k8s',[[-9.3,KZ],[-5,KZ]]],['api-k8s','k8s',[[-2.6,KZ],[.1,KZ]]]
].filter(([id])=>{const need={'c-jump':'jump','jump-cpu':'jump','c-kube':'k8s','kube-api':'k8s','api-k8s':'k8s','ctld-cpu':'cpu','ctld-gpu':'gpu'}[id];return(!need||HAS[need])&&!(id==='jump-cpu'&&!HAS.cpu)}).forEach(([id,pl,p])=>cable(id,pl,p));
const SVT=serviceTrunks(SVRUNS,SVL.xs,DZ),TRUNKS=[];
SVT.trunks.forEach(t=>{const tp=roundedPath(t.pts),tl=tp.getLength(),ts=Math.max(12,Math.round(tl*7));
 const rub=new THREE.Mesh(new THREE.TubeGeometry(tp,ts,.062,8,false),MAT.rubber);rub.castShadow=rub.receiveShadow=true;scene.add(rub);
 const fp=roundedPath(t.pts,.7,.15),m=new THREE.MeshBasicMaterial({color:new THREE.Color(HEX[t.pl]).multiplyScalar(.62),toneMapped:false});
 const fib=new THREE.Mesh(new THREE.TubeGeometry(fp,ts,.042,6,false),m);scene.add(fib);
 const gm=new THREE.MeshBasicMaterial({color:new THREE.Color(HEX[t.pl]),transparent:true,opacity:0,depthWrite:false,toneMapped:false,blending:THREE.AdditiveBlending});
 const sleeve=new THREE.Mesh(new THREE.TubeGeometry(fp,ts,.095,8,false),gm);sleeve.raycast=()=>{};scene.add(sleeve);
 const jm=glow(HEX[t.pl],.9),jg=new THREE.SphereGeometry(.085,10,8);
 t.junctions.forEach(([jx,jz])=>{const node=new THREE.Mesh(jg,jm);node.position.set(jx,.15,jz);node.raycast=()=>{};scene.add(node)});
 TRUNKS.push({pl:t.pl,ids:SV.slice(t.start,t.end+1).map(s=>'c-'+s.id),m,gm,sleeve,jm})});
SV.forEach((s,i)=>{const tap=SVT.taps[i];cable('c-'+s.id,s.pl,tap.pts,{geomPts:tap.tapPts})});
if(S.gpuexp&&S.prom){const gi=SV.indexOf(S.gpuexp),pi=SV.indexOf(S.prom);cable('prom-gpu','mon',[[SVCX(gi)+1.4,10.3+DZ],[SVCX(pi)-1.4,10.3+DZ]])}
const PULSE=[],PGEO=new THREE.SphereGeometry(.13,14,10);
function pulse(id,err=false,rev=false,dur=1100){const e=EDGE[id];if(!e||reduced)return;const c=err?HEX.bad:HEX[e.pl];
 const parts=[0,1,2].map(i=>{const m=new THREE.Mesh(PGEO,new THREE.MeshBasicMaterial({color:new THREE.Color(c).multiplyScalar(err?3:2.6-i*.7),toneMapped:false,transparent:i>0,opacity:1-i*.3}));m.scale.setScalar(1-i*.25);scene.add(m);return m});
 PULSE.push({e,parts,t0:performance.now(),dur:dur*Math.max(.6,e.len/12),rev});e.hot=1}
function tickPulses(now){const psc=pulseScaleForDist(cam.dist,HOMED);
 for(let i=PULSE.length-1;i>=0;i--){const p=PULSE[i],t=(now-p.t0)/p.dur;if(t>=1.08){p.parts.forEach(m=>{scene.remove(m);m.material.dispose()});PULSE.splice(i,1);continue}
  p.parts.forEach((m,k)=>{const tt=t-k*.035;if(tt<0||tt>1){m.visible=false;return}m.visible=true;m.scale.setScalar((1-k*.25)*psc);const pt=(p.e.arc||p.e.path).getPointAt(clamp(p.rev?1-tt:tt,.001,.995));if(pt)m.position.copy(pt)})}
 const mx=Math.max(1,...SV.map(s=>sum(s.b.slice(-8))));
 for(const id in EDGE){const e=EDGE[id];e.hot*=.95;let r,er=0;if(id.startsWith('c-')&&S[id.slice(2)]){const sv=S[id.slice(2)],q=sum(sv.b.slice(-8));r=q/mx;er=q?sum(sv.eb.slice(-8))/q:0;if(sv.mode)er=Math.max(er,.6)}else r=Math.min(1,e.hot*.9);
  e.rate+=(r-e.rate)*.05;e.err+=(er-e.err)*.08;const c=new THREE.Color(HEX[e.pl]).lerp(new THREE.Color(HEX.bad),Math.min(1,e.err*1.6));
  const lod=wireLodScale(e.decl&&!e.hot&&e.rate<.05,cam.dist,HOMED);
  e.m.color.copy(c).multiplyScalar((e.base*lod+e.hot*1.6+e.rate*.9)*(e.dim?.12:1));e.gm.color.copy(c);e.gm.opacity=e.decl||e.dim?0:Math.min(.55,.03+e.rate*.32+e.err*.25);e.sleeve.scale.set(1,1,1);e.sleeve.visible=e.gm.opacity>.035;
  e.arcMat.color.copy(c).multiplyScalar(1.3);e.arcMat.opacity=e.dim?0:Math.min(.72,e.hot*.48+e.rate*.35+e.err*.35);e.arcMesh.visible=e.arcMat.opacity>.03}
 for(const tr of TRUNKS){const es=tr.ids.map(id=>EDGE[id]).filter(Boolean);if(!es.length)continue;
  const r=Math.max(...es.map(e=>e.rate)),h=Math.max(...es.map(e=>e.hot)),er=Math.max(...es.map(e=>e.err)),dim=es.every(e=>e.dim);
  const c=new THREE.Color(HEX[tr.pl]).lerp(new THREE.Color(HEX.bad),Math.min(1,er*1.6));
  tr.m.color.copy(c).multiplyScalar((.62+h*1.4+r*.85)*(dim?.12:1));tr.jm.color.copy(c).multiplyScalar((.9+h*1.2+r*.7)*(dim?.15:1));
  tr.gm.color.copy(c);tr.gm.opacity=dim?0:Math.min(.6,.04+r*.34+er*.25);tr.sleeve.visible=tr.gm.opacity>.035}}

/* ---------- labels: slim text with a leader line down to the part ---------- */
const LBL=$('#labels'),LB=[];
function label(id,html,anchor,cls='',side=false){const el=document.createElement('div');el.className='lb '+cls+(side?' side':'');el.innerHTML=`<div class="in">${html}</div>`;LBL.appendChild(el);const o={id,el,anchor,cls,side,anchorL:null};LB.push(o);return o}
[['Clients',new THREE.Vector3(-17.3,2.9,-8)],['Access',new THREE.Vector3(-10.6,3.4,-8.6)],['Control',new THREE.Vector3(-3.8,3.6,-8.6)]].forEach(([t,v])=>label('g-'+t,`<b>${t}</b>`,v,'g'));
const PLB={};POOLS.forEach(k=>PLB[k]=label('pool-'+k,'',OBJ['pool-'+k].anchor,'g'));const gSV=SV.length?label('g-svc','',new THREE.Vector3((SVCX(0)+SVCX(SV.length-1))/2,1.8,11.5+DZ),'g'):null;
LB.filter(L=>L.cls.includes('g')).forEach(L=>{L.el.addEventListener('pointerdown',e=>e.stopPropagation());L.el.addEventListener('click',e=>{e.stopPropagation();if(L.id.startsWith('pool-'))return select(L.id,true);fly({target:L.anchor.clone().setY(0),dist:HOMED/2.1},700)})});
const IL={};
for(const id in OBJ){const o=OBJ[id];if(o.kind==='pool')continue;const name=o.kind==='node'?o.n.id:o.kind==='svc'?o.s.n:o.kind==='acc'?o.a.n:o.name;IL[id]=label(id,`<div class=hd><i></i><span>${esc(name)}</span><small></small></div><div class=dt></div>`,o.anchor,'it',!!o.side);IL[id].anchorL=o.anchorL||null}
const PX=new THREE.Vector3();let VW=1,VH=1;
const LV=[1,1.55,2.5,4.2];let LEVEL=-9;function levelOf(z){return z>=LV[3]?3:z>=LV[2]?2:z>=LV[1]?1:z>=.62?0:-1}
function placeLabels(){const z=HOMED/cam.dist,lv=levelOf(z),showG=lv===0,showI=lv>=1,showD=lv>=2;if(lv!==LEVEL){LEVEL=lv;onLevel(lv)}
 for(const L of LB){const g=L.cls.includes('g'),vis=L.cls.includes('fleet')?lv===-1:g?showG:showI;if(!vis){if(L.el.style.opacity!=='0')L.el.style.opacity='0';continue}
  PX.copy(L.anchor).project(camera);if(PX.z>1){L.el.style.opacity='0';continue}const x=(PX.x+1)/2*VW,y=(1-PX.y)/2*VH;if(x<-200||x>VW+200||y<-100||y>VH+100){L.el.style.opacity='0';continue}
  L.el.style.opacity='1';L.el.style.transform=`translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;L.el.classList.toggle('det',showD)}
 placeFocus(lv)}

/* ---------- camera control ---------- */
const ray=new THREE.Raycaster(),MP=new THREE.Vector2(),GP=new THREE.Plane(new THREE.Vector3(0,1,0),0);
function groundAt(px,py){MP.set(px/VW*2-1,-(py/VH)*2+1);ray.setFromCamera(MP,camera);const p=new THREE.Vector3();return ray.ray.intersectPlane(GP,p)?p:null}
function fitDist(box3,pad=.9){const c=box3.getCenter(new THREE.Vector3());const d=new THREE.Vector3(Math.sin(cam.yaw)*Math.cos(cam.pitch),Math.sin(cam.pitch),Math.cos(cam.yaw)*Math.cos(cam.pitch));
 const up0=new THREE.Vector3(0,1,0),rt=new THREE.Vector3().crossVectors(up0,d).normalize(),up=new THREE.Vector3().crossVectors(d,rt).normalize();let mx=0,my=0;const v=new THREE.Vector3();
 for(let i=0;i<8;i++){v.set(i&1?box3.max.x:box3.min.x,i&2?box3.max.y:box3.min.y,i&4?box3.max.z:box3.min.z).sub(c);mx=Math.max(mx,Math.abs(v.dot(rt)));my=Math.max(my,Math.abs(v.dot(up)))}
 const hh=Math.max(my,mx/ASP)/pad;return{target:c,dist:hh/TH}}
const homeBox=(()=>{scene.updateMatrixWorld(true);const b=new THREE.Box3(),boxes=[];
 for(const id in OBJ){const o=OBJ[id];if(!o||o.kind==='node'||!o.group)continue;b.setFromObject(o.group);if(!b.isEmpty())boxes.push({minX:b.min.x,maxX:b.max.x,minZ:b.min.z,maxZ:b.max.z})}
 SVT.trunks.forEach(t=>boxes.push({minX:t.xLane-.4,maxX:SVCX(t.end),minZ:t.zLane-.4,maxZ:t.zLane+.4}));
 const hb=computeHomeBox(boxes);return new THREE.Box3(new THREE.Vector3(...hb.min),new THREE.Vector3(...hb.max))})();
const TOP_P=THREE.MathUtils.degToRad(80);
function viewAt(yaw,pitch,b=homeBox,pad=.96){const oy=cam.yaw,op=cam.pitch;cam.yaw=yaw;cam.pitch=pitch;const f=fitDist(b,pad);cam.yaw=oy;cam.pitch=op;return{...f,yaw,pitch}}
function topView(){return viewAt(0,TOP_P)}
function isoView(){const f=viewAt(Math.PI/4,PITCH);HOMED=f.dist;return f}
function fly(to,dur=850,done=null){if(anim&&anim.done){const prev=anim.done;anim=null;prev()}
 const from={t:cam.target.clone(),d:cam.dist,y:cam.yaw,p:cam.pitch};const ty=to.yaw??cam.base;let dy=((ty-from.y)%(Math.PI*2)+Math.PI*3)%(Math.PI*2)-Math.PI;
 if(to.yaw!=null)cam.base=to.yaw;anim={from,to:{t:to.target||cam.target.clone(),d:to.dist??cam.dist,y:from.y+dy,p:to.pitch??cam.pitch},t0:performance.now(),dur:reduced?1:dur,done};lastInput=performance.now()}
function homeView(){return isoView()}
function home(){const p=cam.pitch;cam.pitch=PITCH;const hv=homeView();cam.pitch=p;fly({...hv,yaw:Math.PI/4,pitch:PITCH});select(null)}
function rotate(d,step=Math.PI/2){const sn=step===Math.PI/2?Math.round((cam.base-Math.PI/4)/step)*step+Math.PI/4:cam.base;fly({yaw:sn+d*step},step===Math.PI/2?700:260)}
function tilt(deg){fly({pitch:clamp(cam.pitch+THREE.MathUtils.degToRad(deg),PMIN,PMAX)},260)}
const PMIN=THREE.MathUtils.degToRad(12),PMAX=THREE.MathUtils.degToRad(82);
let drag=null,moved=false;
stage.addEventListener('contextmenu',e=>e.preventDefault());
let orb=null;
/* mouse: left-drag turns and tilts the view, right-drag (or Shift-drag) pans, a plain click selects */
stage.addEventListener('pointerdown',e=>{if(e.button>2)return;const r=stage.getBoundingClientRect(),pan=e.button===2||e.button===1||e.shiftKey;
 drag={x:e.clientX,y:e.clientY,pan,t:cam.target.clone(),g:groundAt(e.clientX-r.left,e.clientY-r.top),yaw:cam.yaw,p:cam.pitch,btn:e.button};moved=false;stage.setPointerCapture(e.pointerId);lastInput=performance.now()});
stage.addEventListener('pointermove',e=>{const r=stage.getBoundingClientRect(),px=e.clientX-r.left,py=e.clientY-r.top;
 if(drag){if(!moved&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<4)return;if(!moved){moved=true;if(anim&&anim.done){const cb=anim.done;anim=null;cb()}else anim=null;ZT.on=false;spin=false;stage.classList.add(drag.pan?'drag':'orbit')}lastInput=performance.now();
  if(drag.pan){if(!drag.g)return;cam.target.copy(drag.t);placeCamera();const g1=groundAt(px,py);if(g1){cam.target.copy(drag.t).add(drag.g.clone().sub(g1));placeCamera()}return}
  cam.yaw=drag.yaw-(e.clientX-drag.x)*.006;cam.base=cam.yaw;cam.pitch=clamp(drag.p+(e.clientY-drag.y)*.004,PMIN,PMAX);placeCamera();updOrbit();return}
 hoverAt(px,py)});
stage.addEventListener('pointerup',e=>{stage.classList.remove('drag','orbit');const was=moved,b=drag?drag.btn:0;drag=null;if(was||b!==0)return;const r=stage.getBoundingClientRect();const id=pickAt(e.clientX-r.left,e.clientY-r.top);if(id)select(id,true)});
stage.addEventListener('wheel',e=>{e.preventDefault();lastInput=performance.now();const r=stage.getBoundingClientRect(),px=e.clientX-r.left,py=e.clientY-r.top;if(anim&&anim.done){const cb=anim.done;anim=null;cb()}else anim=null;const dy=clamp(e.deltaMode===1?e.deltaY*33:e.deltaY,-240,240);
 if(RE.classList.contains('native')&&FEED&&FEED.onZoomOutTo2d&&dy>0&&cam.dist>=HOMED*2.95){FEED.onZoomOutTo2d();return}
 ZT.dist=clamp((ZT.on?ZT.dist:cam.dist)*Math.exp(dy*.0016),HOMED*.16,HOMED*3.4);ZT.px=px;ZT.py=py;ZT.on=true;ZP.x=px;ZP.y=py;ZP.t=performance.now()},{passive:false});
/* smooth zoom: glide toward the wheel's target, keeping the point under the cursor fixed */
const ZT={on:false,dist:90,px:0,py:0},ZP={x:-1,y:-1,t:0};
function tickZoom(){if(!ZT.on||anim)return;const p0=groundAt(ZT.px,ZT.py);const nd=cam.dist+(ZT.dist-cam.dist)*.2;cam.dist=Math.abs(nd-ZT.dist)<ZT.dist*.002?ZT.dist:nd;placeCamera();const p1=groundAt(ZT.px,ZT.py);if(p0&&p1){cam.target.add(p0.sub(p1));placeCamera()}if(cam.dist===ZT.dist)ZT.on=false}
$('#b-rl').onclick=()=>rotate(-1);$('#b-rr').onclick=()=>rotate(1);$('#b-home').onclick=home;
$('#b-in').onclick=()=>{ZP.t=0;fly({dist:cam.dist/1.5},350)};$('#b-out').onclick=()=>fly({dist:Math.min(HOMED*3.4,cam.dist*1.5)},350);
onKey(e=>{if(e.target.matches('input,select,textarea'))return;const k=e.key.toLowerCase();
 if(k==='q')rotate(-1,e.shiftKey?Math.PI/12:Math.PI/2);else if(k==='e')rotate(1,e.shiftKey?Math.PI/12:Math.PI/2);else if(k==='r')tilt(5);else if(k==='f')tilt(-5);else if(k==='escape'){if(R2.k)closeRack(true);else sel?select(null,false,true):home()}else if(R2.k&&(k==='arrowup'||k==='arrowdown')){e.preventDefault();rackStep(k==='arrowup'?-1:1)}else if(k==='0')home();else if(k==='+'||k==='=')$('#b-in').click();else if(k==='-')$('#b-out').click()});

/* ---------- hover, pick, select: an outline glow instead of rings ---------- */
const shown=o=>{for(let p=o;p;p=p.parent)if(!p.visible)return false;return true};
function pickAt(px,py){MP.set(px/VW*2-1,-(py/VH)*2+1);ray.setFromCamera(MP,camera);const hs=ray.intersectObjects(PICK,false).filter(h=>shown(h.object));if(!hs.length)return null;const id=hs[0].object.userData.id;
 if(id.startsWith('pool-')){const k=id.slice(5),n=hs.find(h=>{const i=h.object.userData.id;return i.startsWith('n-')&&N[i.slice(2)]&&N[i.slice(2)].k===k});if(n)return n.object.userData.id}return id}
let hov=null,hT=0,sel=null;
const hasAnc=(a,b)=>{for(let p=a;p;p=p.parent)if(p===b)return true;return false};
function outlineSet(){const a=sel&&OBJ[sel]?OBJ[sel].group:null,b=hov&&OBJ[hov]&&hov!==sel?OBJ[hov].group:null,s=[];
 if(a&&(!b||!hasAnc(a,b)))s.push(a);if(b&&(!a||!hasAnc(b,a)))s.push(b);outline.selectedObjects=s}
function hoverAt(px,py){const now=performance.now();if(now-hT<40)return;hT=now;let id=pickAt(px,py);if(id&&id.startsWith('client-'))id=null;if(id===hov)return;hov=id;if(THEMES[THEME].motion)boing(id);stage.style.cursor=id?'pointer':'';
 $$('.lb.hl').forEach(e=>e.classList.remove('hl'));if(id&&IL[id])IL[id].el.classList.add('hl');outlineSet()}
function select(id,flyTo=false,back=false){if(id&&id.startsWith('client-'))id=null;sel=id;outlineSet();if(FEED&&FEED.onSelect&&!QUIET)FEED.onSelect(id);
 if(id&&flyTo){const o=OBJ[id];const b=new THREE.Box3().setFromObject(o.kind==='node'?OBJ['pool-'+o.n.k].group:o.group);b.expandByScalar(o.kind==='node'||o.kind==='pool'?1.2:2.2);if(o.kind!=='pool'&&o.kind!=='client')flyInside(id);else if(o.kind==='pool')openRack(id.slice(5),null,true);else{const f=fitDist(b,.75);f.dist=clamp(f.dist,HOMED*.18,HOMED*.62);f.yaw=.32;fly(f)}}
 if(back&&!id)fly({dist:HOMED*.82});
 FHTML='';setTimeout(refreshFocus,0);$('#crumb').innerHTML=id?`Cluster › <b>${esc(nameOf(id))}</b>`:'<b>Cluster</b>';renderRight()}
const nameOf=id=>id.startsWith('n-')?id.slice(2):id.startsWith('s-')?S[id.slice(2)].n:id.startsWith('pool-')?OBJ[id].label:AC[id]?AC[id].n:id;

/* ---------- state → visuals ---------- */
function visuals(t){for(const n of NODES){const o=OBJ['n-'+n.id],st=nodeSt(n);o.stripM.color.set(STC[st]).multiplyScalar(st==='off'?.35:1.9);
  const busy=n.power&&n.jobs.length,rate=busy?6+n.cpu/12:1.2;o.leds.forEach((m,i)=>{const on=n.power&&(i===0||Math.sin(t*.001*rate*(1+i*.7)+i*2)>.2);m.color.setHex(i===0?HEX[n.k==='k8s'?'k8s':n.k]:HEX.accent).multiplyScalar(on?1.8:.1)});
  if(o.bars)o.bars.forEach((m,i)=>{const x=n.f.has('xid');m.color.setHex(x?HEX.bad:HEX.gpu).multiplyScalar(!n.power?.05:x?(Math.sin(t*.008+i)>0?2:.3):.15+n.gu[i]/100*2)});
  if(o.jb){const j=n.power&&n.jobs[0];o.jb.visible=!!j;if(j)o.jobM.color.set(jobColor(j.id)).multiplyScalar(1.6+Math.sin(t*.004+j.id)*.3)}
  o.body.material=SWAPM(o.body,n.power?MAT.srv:MAT.dark);bea(o.beacon,st,t)}
 const ringSt=(R,st,t)=>{if(!R)return;const c=st==='ok'?HEX.ok:st==='warn'?HEX.warn:st==='off'?HEX.off:HEX.bad;R.ringM.color.setHex(c).multiplyScalar(isLight()?.9:1.4);const pul=st==='bad'?.5+.5*Math.sin(t*.008):1;R.ringM.opacity=(st==='ok'?.55:.95)*pul;const sc=st==='bad'?1+.06*Math.sin(t*.008):1;R.ring.scale.set(sc,sc,sc)};
 POOLS.forEach(k=>ringSt(RRING[k],stOf('pool-'+k),t));
 for(const s of SV){const o=OBJ['s-'+s.id],st=svcSt(s);ringSt(o,st,t);o.stM.color.set(STC[st]).multiplyScalar(2);bea(o.beacon,st,t)}
 for(const id in AC){if(!ACHAS(id))continue;const o=OBJ[id],st=AC[id].down?'bad':'ok';ringSt(o,st,t);o.stM.color.set(STC[st]).multiplyScalar(2);o.lightM.color.setHex(HEX[AC[id].pl]).multiplyScalar(AC[id].down?.2:1.5);bea(o.beacon,st,t)}
 /* fans spin with load, floor glows with heat */
 POOLS.forEach(k=>{const l=NODES.filter(n=>n.k===k&&n.power),load=l.length?sum(l.map(n=>n.gu?sum(n.gu)/n.gu.length:n.cpu))/l.length:0;OBJ['pool-'+k].fans.forEach(f=>f.speed=.6+load/12)});
 FANS.forEach(f=>f.rot.rotation.y+=f.speed*.016);
 HEATS.forEach(h=>{const l=NODES.filter(n=>n.k===h.k&&n.power),tm=l.length?Math.max(...l.map(n=>n.temp)):30,v=clamp((tm-55)/30,0,1);h.mesh.material.color.setHSL((.6-.6*v),1,.5);h.mesh.material.opacity=.06+v*.5})}
function bea(b,st,t){const on=st==='warn'||st==='bad';b.g.visible=on;if(!on)return;const c=st==='bad'?HEX.bad:HEX.warn,k=st==='bad'?1.5+Math.sin(t*.006)*.6:1.5;b.m.color.setHex(c).multiplyScalar(k);b.hm.color.setHex(c);b.hm.opacity=.12+(st==='bad'?Math.max(0,Math.sin(t*.006))*.1:0);b.rg.material.color.setHex(c).multiplyScalar(k);const s=1+((t*.0012)%1)*.6;b.rg.scale.set(s,s,s);b.rg.material.opacity=1-((t*.0012)%1)}

/* ---------- live simulation ---------- */
function feed(e){ST.feed.unshift(Object.assign({t:new Date()},e));ST.feed.length=Math.min(ST.feed.length,40)}
function request(fs){if(!SV.length)return;const tot=sum(SV.map(s=>s.w));let r=Math.random()*tot,s=SV[0];for(const x of SV){r-=x.w;if(r<=0){s=x;break}}if(fs&&S[fs])s=S[fs];
 const node=pick(NODES.filter(n=>n.k!=='k8s')).id,path=pick(s.paths).replace('{n}',node);let code='200',e=false;
 if(s.mode==='503'){code='503';e=true}else if(s.mode==='429'){code='429';e=true}else if(s.mode==='tls'){code='TLS';e=true}
 s.b[39]++;if(e)s.eb[39]++;feed({to:s.n,path,code,e,go:'s-'+s.id});pulse('c-'+s.id,e,false,s.mode==='slow'?2600:1100)}
function background(){const r=Math.random();
 if(r<.22){const tp=HAS.teleport&&Math.random()<.35,d=tp?AC.teleport.down:AC.login.down;pulse(tp?'c-tp':'c-login',d);if(tp&&!d)setTimeout(()=>pulse('tp-login'),700)}
 else if(r<.45){const ok=!AC.ctld.down;pulse('login-ctld',!ok);if(ok)setTimeout(()=>pulse(HAS.gpu&&(!HAS.cpu||Math.random()<.5)?'ctld-gpu':'ctld-cpu'),800)}
 else if(r<.58&&EDGE['prom-gpu'])pulse('prom-gpu',false,true);else if(r<.66&&HAS.jump)pulse('jump-cpu');else if(r<.74&&HAS.k8s){pulse('c-kube');setTimeout(()=>pulse('kube-api'),700);setTimeout(()=>pulse('api-k8s'),1400)}}
SI(()=>{if(!PAUSED()&&!window.LIVE)request()},380);SI(()=>{if(!PAUSED()&&!window.LIVE)background()},650);
function PAUSED(){return !!(window.REPLAY&&REPLAY.on)}
SI(()=>{if(PAUSED())return;SV.forEach(s=>{s.b.shift();s.b.push(0);s.eb.shift();s.eb.push(0)})},1500);
SI(()=>{if(PAUSED())return;if(!window.LIVE)for(const n of NODES){const busy=n.jobs.length&&n.power;n.cpu=clamp(n.cpu+rnd(-4,4),busy?45:1,busy?92:12);
  const tg=n.f.has('heat')?92:n.f.has('fan')?88:(busy?50:44)+(n.k==='gpu'&&busy?18:0);n.temp+=(tg-n.temp)*.25+rnd(-.4,.4);if(n.gu)n.gu=n.gu.map(u=>busy?clamp(u+rnd(-5,5),70,99):clamp(u+rnd(-1,1),0,3))}
 ST.mem=clamp(ST.mem+rnd(-.1,.1),8.6,10.2);renderHUD()},1000);

/* ---------- actions ---------- */
function ticket(s){const t={key:'OPS-'+ST.seq++,s,st:'Open'};ST.tk.push(t);setTimeout(()=>logEvent('s-jira','ticket '+t.key+' opened: '+s,'info'),0);feed({to:'Jira',path:'ticket '+t.key+' opened: '+s,code:'new',e:false,go:'s-jira'});pulse('c-jira',false,true);return t}
function nodeAct(id,a,quiet){const n=N[id];if(window.LIVE&&!quiet)return liveAct(id,a);
 if(a==='off'){n.power=false;n.bcm='DOWN';n.ev='Power Off';setTimeout(()=>{if(!n.power){n.drain=n.drain||'node down';renderHUD()}},1500)}
 else if(a==='heat'){n.f.add('heat');n.ev='Temperature critical'}
 else if(a==='fan'){n.f.add('fan');n.ev='Fan failure: critical';if(!quiet)setTimeout(()=>ticket(`${id}: fan failure`),1800)}
 else if(a==='xid'){n.f.add('xid');n.ev='GPU fell off the bus';if(!quiet)setTimeout(()=>{n.drain='NHC: GPU fell off the bus';ticket(`${id}: XID 79`);renderHUD()},1800)}
 else if(a==='drain')n.drain='manual drain';else if(a==='notready')n.f.add('notready');
 else if(a==='clear'){n.power=true;n.bcm='UP';n.f.clear();n.drain='';n.ev='Faults cleared'}
 renderHUD()}
function svcAct(id,m){S[id].mode=m==='clear'?null:m;if(m!=='clear')[250,800,1500].forEach(t=>setTimeout(()=>{if(S[id].mode)request(id)},t));renderHUD()}
function accAct(id,down){AC[id].down=down;if(id==='ctld'&&S.slurmrestd)S.slurmrestd.mode=down?'503':null;renderHUD()}
function clearAll(){NODES.forEach(n=>nodeAct(n.id,'clear'));SV.forEach(s=>s.mode=null);for(const k in AC)AC[k].down=false;ST.tk.forEach(t=>t.st='Resolved');renderHUD()}

/* ---------- why? ---------- */
function why(id){const n=id.startsWith('n-')?N[id.slice(2)]:null,s=id.startsWith('s-')?S[id.slice(2)]:null;
 if(n&&n.live&&n.label&&nodeSt(n)!=='ok')return n.label+(n.drain?` · Slurm: ${n.drain}`:'');
 if(n){if(!n.power)return'The BMC reports it powered off, so Slurm drains a node it can no longer reach.';if(n.f.has('xid'))return'Its GPUs dropped off the PCIe bus (XID 79); the health check drains it.';if(n.f.has('notready'))return'The kubelet stopped reporting; Kubernetes stops scheduling pods on it.';
  if(n.f.has('fan'))return`Fans failed, so it runs at ${Math.round(n.temp)} °C; a ticket follows.`;if(n.f.has('heat'))return`It is at ${Math.round(n.temp)} °C, above the safe limit.`;if(n.drain)return`Slurm drained it (${n.drain}); nothing new starts until it resumes.`}
 if(s){if(s.mode==='503')return'It answers 503 to every call; clients should retry with backoff.';if(s.mode==='429')return'It is rate limiting; clients must wait for Retry-After.';if(s.mode==='tls')return'Its certificate expired; clients that check dates refuse it.';if(s.mode==='slow')return'Answers take seconds; watch for client timeouts.';if(id==='s-jira')return'A ticket is still open.'}
 if(AC[id])return id==='ctld'?'The Slurm controller is down: sinfo and squeue fail.':'It refuses new connections.';return''}

/* ---------- HUD ---------- */
const dial=(v,c,t,l)=>{const p=clamp(v,0,1)*97.4;return`<div class="dial"><svg viewBox="0 0 36 36"><circle class="tr" cx="18" cy="18" r="15.5"/><circle cx="18" cy="18" r="15.5" stroke="${c}" stroke-dasharray="${p.toFixed(1)} 100"/></svg><b>${t}</b><span>${l}</span></div>`};
function attention(){const a=[];NODES.forEach(n=>{const st=nodeSt(n);if(st!=='ok')a.push([st,n.id,n.unknown?'no data':!n.power?'powered off':n.f.has('xid')?'GPUs fell off the bus':n.f.has('notready')?'NotReady':n.f.has('fan')?'fan failure':n.f.has('heat')?'overheating':'drained','n-'+n.id])});
 SV.forEach(s=>s.mode&&a.push([svcSt(s),s.n,MODE[s.mode],'s-'+s.id]));for(const k in AC)AC[k].down&&a.push(['bad',AC[k].n,'refusing connections',k]);
 ST.tk.filter(t=>t.st!=='Resolved').forEach(t=>a.push(['warn','Jira '+t.key,t.s,'s-jira']));return a}
const IC={node:'<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="7" rx="1.5"/><rect x="4" y="14" width="16" height="7" rx="1.5"/><path d="M8 6.5h.01M8 17.5h.01"/></svg>',
 svc:'<svg viewBox="0 0 24 24"><path d="M12 3 3 8l9 5 9-5-9-5z"/><path d="m3 13 9 5 9-5"/></svg>',mem:'<svg viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/></svg>',
 bell:'<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2z"/><path d="M10 21h4"/></svg>',pulse:'<svg viewBox="0 0 24 24"><path d="M3 12h4l3-7 4 14 3-7h4"/></svg>',
 err:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5h.01"/></svg>',ok:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></svg>'};
/* update a panel in place so hover, tooltips and clicks survive the live refresh */
const MT=document.createElement('template');
function morph(a,b){if(a.nodeType!==b.nodeType||a.nodeName!==b.nodeName){a.replaceWith(b.cloneNode(true));return}
 if(a.nodeType===3){if(a.nodeValue!==b.nodeValue)a.nodeValue=b.nodeValue;return}if(a.nodeType!==1)return;
 for(const at of [...a.attributes])if(!b.hasAttribute(at.name)&&at.name!=='style')a.removeAttribute(at.name);for(const at of [...b.attributes])if(a.getAttribute(at.name)!==at.value)a.setAttribute(at.name,at.value);
 const ac=[...a.childNodes],bc=[...b.childNodes];if(ac.length!==bc.length){a.replaceChildren(...bc.map(n=>n.cloneNode(true)));return}for(let i=0;i<ac.length;i++)morph(ac[i],bc[i])}
function setHTML(el,html){MT.innerHTML=html;const b=MT.content;const ac=[...el.childNodes],bc=[...b.childNodes];if(ac.length!==bc.length){el.replaceChildren(...bc);return}for(let i=0;i<ac.length;i++)morph(ac[i],bc[i])}
const compact=v=>v>=1000?(v/1000).toFixed(1)+'k':String(v);
function renderMini(okN,nN,okS,att){const sv=SV.length,app=$('#app');
 if(app.classList.contains('lc')){setHTML($('#lmini'),`<button class="mi" data-x="l" data-st="${okN<nN?'warn':'ok'}" title="Slurm nodes ${okN}/${nN}">${IC.node}<b>${okN}/${nN}</b></button>
  <button class="mi" data-x="l" data-st="${okS<sv?'bad':'ok'}" title="Services ${okS}/${sv}">${IC.svc}<b>${okS}/${sv}</b></button>
  <button class="mi" data-x="l" title="${ST.mem.toFixed(1)} GB free · memory governor L${ST.lvl??0}">${IC.mem}<b>${ST.mem.toFixed(0)}G</b></button>
  <button class="mi${att.length?' ring':''}" data-x="l" data-st="${att.length?'warn':'ok'}" title="${att.length?att.map(a=>a[1]+' · '+a[2]).join('\n'):'All clear'}">${IC.bell}${att.length?`<span class="bd">${att.length}</span>`:''}<b>${att.length?'alarm':'clear'}</b></button>
  <div class="msep"></div>${POOLS.map(k=>`<div class="mpool" title="${OBJ['pool-'+k].label}"><span data-s="--c:var(--${k})"></span><div class="mdots">${NODES.filter(n=>n.k===k).map(n=>`<button data-go="n-${n.id}" data-st="${nodeSt(n)}" title="${n.id} · ${slurmSt(n)} · ${Math.round(n.temp)}°C"></button>`).join('')}</div></div>`).join('')}
  <div class="msep"></div><div class="mpool" title="Services"><div class="mdots">${SV.map(s=>{const e=sum(s.eb);return`<button data-go="s-${s.id}" data-st="${s.mode?'bad':e?'warn':'ok'}" title="${esc(s.n)}${s.mode?' · '+esc(MODE[s.mode]):''}" data-s="border-radius:50%"></button>`}).join('')}</div></div>`)}
 if(app.classList.contains('rc')){const tot=sum(SV.map(s=>sum(s.b))),err=sum(SV.map(s=>sum(s.eb))),mx=Math.max(1,...SV.map(s=>sum(s.b)));
  setHTML($('#rmini'),`${sel?`<div class="msel" data-x="r" title="${esc(nameOf(sel))} · open the inspector">${esc(nameOf(sel).slice(0,6))}</div><div class="msep"></div>`:''}
  <button class="mi" data-x="r" title="${tot} requests a minute">${IC.pulse}<b>${compact(tot)}</b></button>
  <button class="mi" data-x="r" data-st="${err?'bad':'ok'}" title="${err} errors a minute">${err?IC.err:IC.ok}<b>${err}</b></button>
  <div class="msep"></div><div class="mbars" title="requests per service">${SV.map(s=>`<button data-go="s-${s.id}" data-st="${s.mode?'bad':'ok'}" data-s="--c:var(--${s.pl});height:${Math.max(6,sum(s.b)/mx*100).toFixed(0)}%" title="${esc(s.n)} · ${sum(s.b)}/min"></button>`).join('')}</div>
  <div class="msep"></div><div class="mlive"><i></i>LIVE</div>`)}}
function setRail(side,c){const app=$('#app');app.classList.toggle(side==='l'?'lc':'rc',c);const b=$(side==='l'?'#tl':'#tr');const nm=side==='l'?'health':'traffic';b.title=(c?'Expand ':'Collapse ')+nm+' panel ( '+(side==='l'?'[':']')+' )';b.setAttribute('aria-label',(c?'Expand ':'Collapse ')+nm+' panel');
 try{localStorage.setItem('wb-rail-'+side,c?'1':'0')}catch(e){}renderHUD()}
function setDock(c,save=true){const app=$('#app');app.classList.toggle('dc',c);const b=$('#td');if(b){b.title=(c?'Expand':'Collapse')+' test run dock';b.setAttribute('aria-label',b.title);b.setAttribute('aria-expanded',c?'false':'true')}
 if(save)try{localStorage.setItem('wb-dock',c?'1':'0')}catch(e){}}
$('#tl').onclick=()=>setRail('l',!$('#app').classList.contains('lc'));$('#tr').onclick=()=>setRail('r',!$('#app').classList.contains('rc'));
$('#td').onclick=e=>{e.stopPropagation();setDock(!$('#app').classList.contains('dc'))};
$('#dock .dock-hd').onclick=()=>{if($('#app').classList.contains('dc'))setDock(false)};
['#lmini','#rmini'].forEach(q=>$(q).addEventListener('click',e=>{const t=e.target.closest('[data-x]');if(t&&!e.target.closest('[data-go]'))setRail(t.dataset.x,false)}));
onKey(e=>{if(/INPUT|TEXTAREA/.test((ROOT.activeElement||{tagName:''}).tagName))return;if(e.key==='[')setRail('l',!$('#app').classList.contains('lc'));if(e.key===']')setRail('r',!$('#app').classList.contains('rc'))});
const RO=new ResizeObserver(()=>{const prev=HOMED;resize();const hv=homeView();
 if(anim&&anim.home){anim.to.t.copy(hv.target);anim.to.d=hv.dist}
 else if(!sel&&!R2.k&&prev>0&&Math.abs(cam.dist-prev)<prev*.15){cam.target.copy(hv.target);cam.dist=hv.dist;placeCamera()}});RO.observe(stage);
function renderHUD(){const sl=NODES.filter(n=>n.k!=='k8s'),okN=sl.filter(n=>nodeSt(n)==='ok').length,okS=SV.filter(s=>!s.mode).length,att=attention();
 const sv=SV.length,mxq=Math.max(1,...SV.map(s=>sum(s.b)));
 const tile=n=>{const st=nodeSt(n),ld=n.power?(n.gu?sum(n.gu)/n.gu.length:n.cpu):0;return`<button class="nt" data-go="n-${n.id}" data-st="${st}" title="${n.id} · ${slurmSt(n)}"><b>${n.id}</b><em>${n.power?Math.round(n.temp)+'°':'off'}</em><u><i data-s="width:${ld.toFixed(0)}%"></i></u></button>`};
 const pool=(k,t)=>`<div class="pg"><h4><span data-s="--c:var(--${k==='k8s'?'k8s':k})"></span>${t}<small>${NODES.filter(n=>n.k===k&&nodeSt(n)==='ok').length}/${NODES.filter(n=>n.k===k).length}</small></h4><div class="nts">${NODES.filter(n=>n.k===k).map(tile).join('')}</div></div>`;
 setHTML($('#left'),`<div class="sec"><h3>HEALTH</h3><div class="kpis"><div data-st="${okN<sl.length?'warn':'ok'}"><b>${okN}/${sl.length}</b><span>Slurm nodes</span></div><div data-st="${okS<sv?'bad':'ok'}"><b>${okS}/${sv}</b><span>Services</span></div><div><b>${ST.mem.toFixed(1)}<small> GB</small></b><span>free · L${ST.lvl??0}</span></div></div></div>
 ${att.length?`<div class="sec"><h3>ALARMS · ${att.length}</h3><ul class="alarms">${att.map(([st,n,t,g])=>`<li data-go="${g}" data-s="--st:var(--${st==='off'?'dim':st})"><b>${esc(n)} · ${esc(t)}</b><small>${esc(why(g))}</small></li>`).join('')}</ul></div>`:''}
 <div class="sec"><h3>NODES <small>temp · load</small></h3>${HAS.cpu?pool('cpu','CPU'):''}${HAS.gpu?pool('gpu','GPU'):''}${HAS.k8s?pool('k8s','Kubernetes'):''}</div>
${(()=>{const js=NODES.flatMap(n=>n.jobs.map(j=>({...j,node:n.id})));return js.length?`<div class="sec"><h3>JOBS <small>${js.length} running</small></h3><div class="jbl">${js.map(j=>`<button data-go="n-${j.node}"><i data-s="background:${jobHex(j.id)}"></i><b>#${j.id}</b><span>${esc(j.n||'job')}</span><small>${esc(j.u)} · ${j.node}</small></button>`).join('')}</div></div>`:''})()}
 <div class="sec"><h3>SERVICES <small>${okS}/${sv} up</small></h3><div class="svc">${SV.map(s=>{const e=sum(s.eb),st=s.mode?'bad':e?'warn':'ok';return`<button data-go="s-${s.id}" data-st="${st}" title="${esc(s.n)}${s.mode?' · '+esc(MODE[s.mode]):''}"><i></i>${esc(s.n)}</button>`}).join('')}</div></div>
 ${att.length?'':'<p class="tipl">All clear. Click a tile or a part on the model, then break it to see what happens.</p>'}`);
 renderMini(okN,sl.length,okS,att);updMood(att);
 const pn=$('#p-nodes');pn.dataset.st=okN<sl.length?'warn':'ok';pn.textContent=`Nodes ${okN}/${sl.length}`;const ps=$('#p-svc');ps.dataset.st=okS<SV.length?'bad':'ok';ps.textContent=`Services ${okS}/${SV.length}`;
 const pa=$('#p-att');pa.dataset.st=att.length?'warn':'ok';pa.textContent=att.length?`${att.length} need attention`:'All clear';
 const pools=PLB;for(const k in pools){const l=NODES.filter(n=>n.k===k),ok=l.filter(n=>nodeSt(n)==='ok').length;pools[k].el.dataset.st=ok<l.length?'warn':'ok';pools[k].el.firstChild.innerHTML=`<i data-s="--c:var(--${ok<l.length?'warn':'ok'})"></i><b>${OBJ['pool-'+k].label}</b> <small data-s="display:inline">${ok}/${l.length}</small>`}
 if(gSV){gSV.el.dataset.st=okS<SV.length?'bad':'ok';gSV.el.firstChild.innerHTML=`<i data-s="--c:var(--${okS<SV.length?'bad':'ok'})"></i><b>Services</b> <small data-s="display:inline">${okS}/${SV.length}</small>`}
 for(const id in IL){const st=OBJ[id].kind==='client'?'ok':stOf(id),L=IL[id];L.el.dataset.st=st;L.el.querySelector('i').style.setProperty('--c',`var(--${st==='off'?'dim':st})`);
  const sm=L.el.querySelector('small'),dt=L.el.querySelector('.dt');const bar=(lab,v,max,txt,c)=>`<div class=r><em>${lab}</em><u><b data-s="width:${clamp(v/max*100,2,100).toFixed(0)}%;background:${c}"></b></u><span>${txt}</span></div>`,row=(lab,txt)=>`<div class=r><em>${lab}</em><span class=w>${txt}</span></div>`;
  if(id.startsWith('n-')){const n=N[id.slice(2)];sm.textContent=slurmSt(n);const tc=n.temp>=80?'#ff5d73':n.temp>=65?'#ffb020':'#3ccf9b';
   dt.innerHTML=bar('temp',n.temp-20,75,Math.round(n.temp)+'°C',tc)+bar('cpu',n.cpu,100,Math.round(n.cpu)+'%','#5b8cff')+(n.gu?bar('gpu',sum(n.gu)/n.gu.length,100,Math.round(sum(n.gu)/n.gu.length)+'%','#a66bff'):'')+row('job',n.jobs.length?esc(n.jobs[0].n)+' · '+esc(n.jobs[0].u):'idle')}
  else if(id.startsWith('s-')){const s=S[id.slice(2)],q=sum(s.b),e=sum(s.eb);sm.textContent=s.mode?MODE[s.mode]:'ok';
   dt.innerHTML=bar('req/min',q,200,q,'#5b8cff')+bar('errors',e,Math.max(5,q*.2),e,e?'#ff5d73':'#3ccf9b')+row('addr',esc((s.addr||'').replace(/^https?:\/\//,'')))}
  else if(AC[id]){sm.textContent=AC[id].down?'down':'up';dt.innerHTML=row('IP',AC[id].ip||`10.141.255.${({login:254,teleport:30,jump:5,ctld:1,dbd:3,apisrv:40,kubectl:254})[id]??'?'}`)+row('host',esc(AC[id].addr))}
  else{sm.textContent='';dt.innerHTML=''}}
 renderRight();scCheck()}
function renderRight(){const el=$('#right');
 if(!sel){const tot=sum(SV.map(s=>sum(s.b))),err=sum(SV.map(s=>sum(s.eb))),mx=Math.max(1,...SV.map(s=>sum(s.b)));
  el.innerHTML=`<div class="sec"><h3>TRAFFIC</h3><div class="card"><div data-s="display:flex;justify-content:space-between;align-items:end"><div><div class="big">${tot}</div><span data-s="color:var(--dim)">requests a minute</span></div><div data-s="text-align:right"><div class="big" data-s="font-size:20px;color:${err?'var(--bad)':'var(--fg)'}">${err}</div><span data-s="color:var(--dim)">errors</span></div></div>
   <div class="rows" data-s="margin-top:12px">${SV.map(s=>{const v=sum(s.b);return`<div class="rr" data-go="s-${s.id}" data-s="--c:var(--${s.pl})"><span>${s.n}</span><i><b data-s="width:${v/mx*100}%"></b></i><span>${v}</span></div>`}).join('')}</div></div></div>
   <div class="sec"><h3>LIVE</h3><ul class="feed">${ST.feed.slice(0,12).map(f=>`<li class="${f.e?'e':''}" data-go="${f.go}"><span class="t">${f.t.toTimeString().slice(0,8)}</span><span>${esc(f.to)} · ${esc(f.path)}</span><span class="c">${esc(f.code)}</span></li>`).join('')}</ul></div>`;return}
 const o=OBJ[sel],st=stOf(sel)==='off'?'dim':stOf(sel),why1=why(sel);
 let kv='',acts='',cmd='',sub='',col='accent',ini='';
 if(o.kind==='node'){const n=o.n;col=n.k==='k8s'?'k8s':n.k;ini=n.gpus?'GPU':'CPU';sub=`${n.k==='k8s'?'Kubernetes':'Slurm'} node · ${n.cpus} CPUs · ${n.mem} GB${n.gpus?' · 8 × H200':''}`;
  kv=`<dt>State</dt><dd>${slurmSt(n)}</dd><dt>Power</dt><dd>${n.power?'On':'Off'}</dd><dt>Temperature</dt><dd>${Math.round(n.temp)} °C</dd><dt>CPU load</dt><dd>${n.power?Math.round(n.cpu):0}%</dd>${n.gpus?`<dt>GPU load</dt><dd>${n.power&&!n.f.has('xid')?Math.round(sum(n.gu)/n.gu.length):0}%</dd>`:''}<dt>BCM</dt><dd>${n.bcm}</dd><dt>Last BMC event</dt><dd>${esc(n.ev)}</dd><dt>Jobs</dt><dd>${n.jobs.map(j=>j.id+' '+j.u).join(', ')||'none'}</dd>`;
  cmd=n.k==='k8s'?`kubectl describe node ${n.id}`:`ssh -J alice@localhost:2220 alice@${n.id}`;
  acts=(n.k==='k8s'?[['notready','NotReady']]:[['off','Power off'],[n.gpus?'xid':'heat',n.gpus?'GPU XID 79':'Overheat'],['fan','Fan failure'],['drain','Drain']]).map(([a,l])=>`<button class="btn bad" data-na="${a}">${l}</button>`).join('')+`<button class="btn pri" data-na="clear">Clear faults</button>`}
 else if(o.kind==='svc'){const s=o.s;col=s.pl;ini=s.tag;sub=`${s.real?'real upstream software':'simulated service'} · ${s.addr}`;kv=`<dt>State</dt><dd>${s.mode?MODE[s.mode]:'answering'}</dd><dt>Requests</dt><dd>${sum(s.b)}/min</dd><dt>Errors</dt><dd>${sum(s.eb)}</dd>`;cmd=s.cmd;
  acts=s.real?'<span data-s="color:var(--dim);font-size:12px">Real software: break it through a scenario below.</span>':(s.id==='jira'?[['503','Outage (503)'],['429','Rate limit']]:s.id==='bmc'?[['tls','Expire TLS'],['503','Outage (503)']]:[['503','Outage (503)'],['slow','Slow answers']]).map(([a,l])=>`<button class="btn bad" data-sa="${a}">${l}</button>`).join('')+(s.real?'':`<button class="btn pri" data-sa="clear">Clear</button>`)}
 else if(o.kind==='acc'){const a=o.a;col=a.pl;ini=a.n.slice(0,2).toUpperCase();sub=a.sub;kv=`<dt>State</dt><dd>${a.down?'refusing connections':'up'}</dd><dt>Address</dt><dd class="mono">${esc(a.addr)}</dd>`;cmd=a.cmd;
  acts=['login','teleport','ctld'].includes(sel)?`<button class="btn bad" data-aa="1">Stop it</button><button class="btn pri" data-aa="0">Start again</button>`:''}
 else if(o.kind==='pool'){const k=sel.slice(5),l=NODES.filter(n=>n.k===k);col=k;ini=k.toUpperCase();sub=`${l.length} nodes`;kv=l.map(n=>`<dt>${n.id}</dt><dd>${slurmSt(n)} · ${Math.round(n.temp)} °C</dd>`).join('')}
 el.innerHTML=`<button class="back" id="ins-back">← Back to traffic</button>
  <div class="card"><div class="ins-h"><div class="sw" data-s="--c:var(--${col})">${esc(ini)}</div><div><b>${esc(nameOf(sel))}</b><small>${esc(sub)}</small></div></div>
  <div class="chips"><span class="chip st" data-s="--st:var(--${st})">${st==='ok'?'healthy':st==='dim'?'off':st==='warn'?'warning':'failing'}</span></div>${why1?`<p data-s="margin:10px 0 0;color:var(--fg2)">${esc(why1)}</p>`:''}</div>
  <div class="sec"><h3>DETAILS</h3><div class="card"><dl class="kv">${kv}</dl>${cmd?`<div class="cmd"><code>${esc(cmd)}</code><button class="btn" data-cp="${esc(cmd)}">Copy</button></div>`:''}</div></div>
  ${acts?`<div class="sec"><h3>BREAK IT, THEN WATCH THE MODEL</h3><div class="acts">${acts}</div></div>`:''}`;
 $('#ins-back').onclick=()=>select(null,false,true)}
ROOT.addEventListener('click',e=>{const t=e.composedPath()[0]||e.target;
 const go=t.closest('[data-go]');if(go&&!t.closest('#stage')){select(go.dataset.go,true);return}
 const cp=t.closest('[data-cp]');if(cp){navigator.clipboard?.writeText(cp.dataset.cp).then(()=>toast('Copied'),()=>toast('Copy was blocked here'));return}
 const na=t.closest('[data-na]');if(na&&sel){nodeAct(sel.slice(2),na.dataset.na);story([sel]);return}
 const sa=t.closest('[data-sa]');if(sa&&sel){svcAct(sel.slice(2),sa.dataset.sa);return}
 const aa=t.closest('[data-aa]');if(aa&&sel){accAct(sel,aa.dataset.aa==='1');return}
 const sc=t.closest('[data-sc]');if(sc){play(sc.dataset.sc);return}});
let tt=0;function toast(m){const t=$('#toast');t.textContent=m;t.classList.add('on');clearTimeout(tt);tt=setTimeout(()=>t.classList.remove('on'),1800)}

/* ---------- incident story: arcs of light between the parts a fault touches ---------- */
const ARCS=[];let lastP=null,arcT=0;
function story(ids){ids.forEach((id,i)=>setTimeout(()=>arcTo(id),i*700))}
function arcTo(id){const o=OBJ[id];if(!o)return;const p=o.anchor.clone();clearTimeout(arcT);
 if(lastP&&lastP.distanceTo(p)>.5){const mid=lastP.clone().add(p).multiplyScalar(.5);mid.y=Math.max(lastP.y,p.y)+3+lastP.distanceTo(p)*.18;
  const curve=new THREE.QuadraticBezierCurve3(lastP.clone(),mid,p.clone()),geo=new THREE.TubeGeometry(curve,90,.04,8,false);
  const m=new THREE.Mesh(geo,glow(HEX.warn,1.7));m.geometry.setDrawRange(0,0);scene.add(m);ARCS.push({m,t0:performance.now(),n:geo.index.count})}
 lastP=p;arcT=setTimeout(clearArcs,9000)}
function clearArcs(){ARCS.forEach(a=>{scene.remove(a.m);a.m.geometry.dispose()});ARCS.length=0;lastP=null}
function tickArcs(now){for(const a of ARCS){const t=Math.min(1,(now-a.t0)/900);a.m.geometry.setDrawRange(0,Math.floor(a.n*(1-(1-t)**3)/3)*3)}}

/* ---------- scenarios + scorecard ---------- */
const LINES=[['Hardware','mgmt',[['node-down',[['BMC farm reports cn002 power Off','n-cn002',()=>nodeAct('cn002','off',1)],['BCM marks cn002 DOWN','s-bcm',()=>{}],['Slurm drains cn002','ctld',()=>{N.cn002.drain='node down'}],['Recovery: cn002 back','n-cn002',()=>nodeAct('cn002','clear')]],
   [['Slurm shows cn002 drained',()=>!!N.cn002.drain,20],['BMC and BCM agree it is down',()=>!N.cn002.power&&N.cn002.bcm==='DOWN',30],['cn002 resumes',i=>i>=3&&N.cn002.power&&!N.cn002.drain,60]]],
  ['fan-failure',[['Fans fail on gpu002','n-gpu002',()=>nodeAct('gpu002','fan',1)],['BMC logs critical events','s-bmc',()=>{}],['A ticket opens','s-jira',()=>ticket('gpu002: fan failure')],['Recovery','n-gpu002',()=>nodeAct('gpu002','clear')]],
   [['A ticket for the gpu002 fan opens',()=>ST.tk.some(t=>/gpu002: fan/.test(t.s)),30],['BMC event shows on gpu002',()=>/Fan|Temp/.test(N.gpu002.ev),30]]],
  ['gpu-xid-storm',[['Both GPU nodes lose their GPUs','pool-gpu',()=>{nodeAct('gpu001','xid',1);nodeAct('gpu002','xid',1)}],['GPU exporter reports XID 79','s-gpuexp',()=>{}],['Health check drains both','ctld',()=>{N.gpu001.drain=N.gpu002.drain='NHC: GPU fell off the bus'}],['A ticket opens','s-jira',()=>ticket('gpu001, gpu002: XID 79')],['Recovery','pool-gpu',()=>{nodeAct('gpu001','clear');nodeAct('gpu002','clear')}]],
   [['gpu001 and gpu002 both drain',()=>!!N.gpu001.drain&&!!N.gpu002.drain,120],['A ticket for XID 79 opens',()=>ST.tk.some(t=>/XID/.test(t.s)),120],['Both resume',i=>i>=4&&!N.gpu001.drain&&!N.gpu002.drain,180]]],
  ['bmc-tls-expired',[['BMC serves an expired certificate','s-bmc',()=>svcAct('bmc','tls')],['Recovery','s-bmc',()=>svcAct('bmc','clear')]],[['Client sees a certificate error',()=>S.bmc.mode==='tls',30],['Requests succeed again',i=>i>=1&&!S.bmc.mode,60]]]]],
 ['Slurm','cpu',[['drain-ticket',[['Slurm drains cn003','ctld',()=>{N.cn003.drain='failing disk'}],['A ticket opens','s-jira',()=>{ST.run.t=ticket('cn003 drained: failing disk')}],['cn003 resumes','n-cn003',()=>{N.cn003.drain=''}],['Ticket resolved','s-jira',()=>{ST.run.t.st='Resolved'}]],
   [['cn003 drains',()=>!!N.cn003.drain,20],['A ticket names cn003',()=>ST.tk.some(t=>/cn003/.test(t.s)),30],['The ticket is resolved',()=>ST.tk.some(t=>/cn003/.test(t.s)&&t.st==='Resolved'),60]]],
  ['slurmctld-outage',[['slurmctld stops','ctld',()=>accAct('ctld',true)],['slurmrestd answers errors','s-slurmrestd',()=>[200,700,1200].forEach(d=>setTimeout(()=>request('slurmrestd'),d))],['slurmctld starts again','ctld',()=>accAct('ctld',false)]],
   [['Controller reported unreachable',()=>AC.ctld.down,30],['slurmrestd errors counted',()=>sum(S.slurmrestd.eb)>0,30],['Recovers without a restart',i=>i>=2&&!AC.ctld.down,90]]]]],
 ['Access','access',[['login-node-down',[['login refuses connections','login',()=>accAct('login',true)],['login is back','login',()=>accAct('login',false)]],[['login refuses connections',()=>AC.login.down,30],['Client reconnects',i=>i>=1&&!AC.login.down,60]]],
  ['teleport-outage',[['Teleport proxy stops','teleport',()=>accAct('teleport',true)],['Direct SSH keeps working','login',()=>pulse('c-login')],['Teleport is back','teleport',()=>accAct('teleport',false)]],[['tsh is refused',()=>AC.teleport.down,30],['Direct SSH keeps working',()=>!AC.login.down,30],['Teleport is back',i=>i>=2&&!AC.teleport.down,60]]]]],
 ['Jira','jira',[['jira-outage',[['Jira answers 503','s-jira',()=>svcAct('jira','503')],['Jira recovers','s-jira',()=>svcAct('jira','clear')]],[['503 answers are counted',()=>sum(S.jira.eb)>0,30],['Jira answers again',i=>i>=1&&!S.jira.mode,60]]],
  ['jira-429',[['Jira rate-limits','s-jira',()=>svcAct('jira','429')],['Back to normal','s-jira',()=>svcAct('jira','clear')]],[['The app sees 429',()=>S.jira.mode==='429',30],['Back to normal',i=>i>=1&&!S.jira.mode,60]]]]],
 ['Kubernetes','k8s',[['k8s-node-notready',[['kgpu001 reports NotReady','n-kgpu001',()=>nodeAct('kgpu001','notready')],['kgpu001 recovers','n-kgpu001',()=>nodeAct('kgpu001','clear')]],[['Client alerts on NotReady',()=>N.kgpu001.f.has('notready'),30],['Ready again',i=>i>=1&&!N.kgpu001.f.has('notready'),60]]]]]];
const SC=Object.fromEntries(LINES.flatMap(([,,l])=>l.map(([nm,st,ck])=>[nm,{st,ck}])));
$('#lines').innerHTML=LINES.map(([g,c,l])=>`<div class="ln" data-s="--c:var(--${c})"><b>${g}</b><span class="chips2">${l.map(([nm])=>`<button class="sc" data-sc="${nm}">${nm}</button>`).join('')}</span></div>`).join('');
let SCORE=null;
function play(nm){if(window.LIVE)return livePlay(nm);const sc=SC[nm];if(!sc)return;if(REPLAY.on)goLive();setDock(false,false);setTimeout(()=>logEvent(null,'scenario '+nm+' started','info'),0);if(ST.run)clearTimeout(ST.run.tm);clearArcs();$$('.sc').forEach(b=>b.classList.remove('run'));$(`[data-sc="${nm}"]`).classList.add('run');
 ST.run={nm,i:-1};SCORE={nm,t0:Date.now(),res:sc.ck.map(()=>null),done:false};select(null);fly(homeView());renderScore();
 const pr=$('#p-run');pr.hidden=false;
 const next=()=>{const r=ST.run;if(!r||r.nm!==nm)return;r.i++;if(r.i>=sc.st.length){finish();return}const [txt,tg,fn]=sc.st[r.i];fn();arcTo(tg);
  $('#run-h').textContent=`TEST RUN · ${nm} · step ${r.i+1} of ${sc.st.length}: ${txt}`;pr.dataset.st='warn';pr.textContent=`Running ${nm} · ${r.i+1}/${sc.st.length}`;renderHUD();r.tm=setTimeout(next,2400)};
 setTimeout(next,900)}
function scCheck(){if(!SCORE||SCORE.done||!ST.run)return;let ch=false;SC[SCORE.nm].ck.forEach(([,f,l],k)=>{if(SCORE.res[k]==null){let ok=false;try{ok=f(ST.run.i)}catch(e){}if(ok){const s=(Date.now()-SCORE.t0)/1000;SCORE.res[k]=s<=l?s:false;ch=true}}});if(ch)renderScore()}
function finish(){scCheck();SCORE.res=SCORE.res.map(v=>v==null?false:v);SCORE.done=true;SCORE.t1=Date.now();renderScore();const ok=SCORE.res.every(v=>v!==false);
 const b=$(`[data-sc="${SCORE.nm}"]`);b.classList.remove('run');b.classList.add(ok?'ok':'no');const pr=$('#p-run');pr.dataset.st=ok?'ok':'bad';pr.textContent=`${SCORE.nm} ${ok?'passed':'had misses'}`;
 $('#run-h').textContent=`TEST RUN · ${SCORE.nm} finished`;ST.run=null}
function renderScore(){if(!SCORE)return;const ck=SC[SCORE.nm].ck,p=SCORE.res.filter(v=>typeof v==='number').length,f=SCORE.res.filter(v=>v===false).length,el=((SCORE.t1||Date.now())-SCORE.t0)/1000;
 $('#score').innerHTML=`<div class="sh"><b>${SCORE.done?(f?'Some checks failed':'All checks passed'):'Checking…'} · ${p}/${ck.length}</b><span class="mono">${esc(SCORE.nm)} · ${el.toFixed(1)} s</span></div>
 <ul>${ck.map(([t,,l],k)=>{const v=SCORE.res[k],c=v==null?(SCORE.done?'no':'wait'):v===false?'no':'ok';return`<li class="${c}"><i></i><span>${esc(t)}</span><em>${v==null?'…':v===false?'missed':v.toFixed(1)+' s'} / ${l} s</em></li>`}).join('')}</ul>`}
/* ---------- live mode: poll the web UI's API and map it onto the model ---------- */
const SVMAP={'bmc-farm':'bmc','bcm-mock':'bcm','jira-mock':'jira','jira-real':'jirareal','gpu-exporter':'gpuexp','dcgm-exporter':'dcgm','real-gpu':'realgpu'},ACMAP={teleport:'teleport',jump:'jump',controller:'ctld','k8s-api':'apisrv'};
const ACTMAP={off:'power-off',on:'power-on',heat:'overheat',fan:'fan-fail',xid:'gpu-xid',clear:'clear'};
function ltoast(msg,bad){const t=document.createElement('div');t.className='ltoast'+(bad?' bad':'');t.textContent=msg;stage.appendChild(t);setTimeout(()=>t.classList.add('out'),3800);setTimeout(()=>t.remove(),4400)}
function liveCluster(c){for(const r of c.nodes||[]){const n=N[r.name];if(!n)continue;n.label=r.power==null?'No data: the BMC farm does not answer for it':r.label;n.power=r.power==='On';n.unknown=r.power==null;if(r.temp!=null)n.temp=r.temp;
  n.f=new Set();if(r.fans_failed)n.f.add('fan');if(r.xid)n.f.add('xid');if(r.temp!=null&&r.temp>=90)n.f.add('heat');if(r.ib_down)n.f.add('ib');if(r.nic_flap)n.f.add('nic');if(n.k==='k8s'&&/notready/i.test(r.label||''))n.f.add('notready');
  n.bcm=r.bcm||'—';n.ev=r.label||'—';if(n.gpus)n.gu=Array(n.gpus).fill(r.gpu_util||0)}
 const sv=c.services||{};for(const k in SVMAP)if(k in sv&&S[SVMAP[k]])S[SVMAP[k]].mode=sv[k]?(S[SVMAP[k]].mode==='503'?null:S[SVMAP[k]].mode):'503';
 for(const k in ACMAP)if(k in sv)AC[ACMAP[k]].down=!sv[k];for(const lg of c.logins||[])if(AC[lg.name]&&'up' in lg)AC[lg.name].down=!lg.up;
 if(S.prom)S.prom.mode=c.alerts===null?'503':null;if(S.alert)S.alert.mode=c.alerts===null?'503':null;ST.alerts=c.alerts||[]}
function liveSlurm(st){if(!st)return;const ns=st.node_states||{},rs=st.node_reasons||{},js=st.node_jobs||{};
 for(const n of NODES){if(n.k==='k8s')continue;n.slst=ns[n.id]||null;n.drain=/drain|down|fail/.test(n.slst||'')?(rs[n.id]||n.slst):'';n.jobs=(js[n.id]||[]).map(j=>({id:j.id,u:j.user,n:'job '+j.id}));
  n.cpu=n.slst==='allocated'?100:n.slst==='mixed'?50:n.jobs.length?60:2}
 if(st.dbd===false)AC.dbd.down=true;else if(st.dbd===true)AC.dbd.down=false;if(S.slurmrestd)S.slurmrestd.mode=null}
let LT=0;const LSV={'bmc-farm':'bmc','bcm-mock':'bcm','jira-mock':'jira'};
function liveTraffic(t){if(!t||!Array.isArray(t.recent))return;for(const [ts,who,svc,shape,code,ms] of t.recent){if(ts<=LT)continue;const id=LSV[svc];if(!id)continue;const s=S[id],e=!(code>=200&&code<400);s.b[39]++;if(e)s.eb[39]++;
  feed({to:s.n,path:String(shape),code:String(code),e,go:'s-'+id});pulse('c-'+id,e,false,ms>1500?2600:1100)}if(t.recent.length)LT=Math.max(LT,...t.recent.map(r=>r[0]))}
async function livePoll(){if(window.REPLAY&&REPLAY.on)return;try{const [c,sl,tr,gv]=await Promise.all([(FEED&&FEED.cluster())||API('/api/cluster'),API('/api/slurm-stats').catch(()=>null),API('/api/traffic?since='+(LT||(Date.now()/1000-5)).toFixed(3)).catch(()=>null),FEED?FEED.gov():API('/api/status').catch(()=>null)]);
  if(gv&&gv.ok!==false&&gv.mem_available!=null){ST.mem=gv.mem_available/2**30;ST.lvl=Math.min(gv.level||0,5)}else{ST.mem=0;ST.lvl='?'}
  liveCluster(c);liveSlurm(sl&&sl.stats);liveTraffic(tr);LIVEERR=0;renderHUD()}catch(e){if(++LIVEERR===3)ltoast('Lost the connection to the workbench API: '+e.message,true)}}
let LIVEERR=0;
async function liveAct(id,a){const act=ACTMAP[a];if(!act){ltoast(`“${a}” is not something the live cluster can do from here.`,true);return}
 const n=N[id];if(n&&n.k!=='gpu'&&a==='xid'){ltoast('GPU errors only apply to GPU nodes.',true);return}
 try{const r=await API(`/api/nodes/${encodeURIComponent(id)}/${act}`,{method:'POST'});const bad=(r.results||[]).filter(x=>x.status!=='ok');ltoast(bad.length?`${id}: ${bad.map(x=>x.target+' '+x.status).join(', ')}`:`${id}: ${act} sent`,!!bad.length);story(['n-'+id]);setTimeout(async()=>{if(FEED)await FEED.refresh();livePoll()},600)}
 catch(e){ltoast(`${id}: ${e.message}`,true)}}
async function livePlay(nm){if(window.REPLAY&&REPLAY.on)goLive();setDock(false,false);try{await API(`/api/scenarios/${encodeURIComponent(nm)}/run`,{method:'POST'});logEvent(null,'scenario '+nm+' started','info');$$('.sc').forEach(b=>b.classList.remove('run','ok','no'));$(`[data-sc="${nm}"]`)?.classList.add('run');liveRun()}
 catch(e){ltoast(`${nm}: ${e.message}`,true)}}
let LRUN=null;
async function liveRun(){let r;try{r=await API('/api/scenarios/run')}catch(e){return}if(!r||!r.name)return;LRUN=r;if(r.running)setDock(false,false);
 const steps=r.steps||[],exp=r.plan_expects||[],got=Object.fromEntries((r.expects||[]).map(x=>[x.label,x])),done=!r.running,ok=r.ok;
 const pr=$('#p-run');pr.hidden=false;const ix=steps.filter(s=>s.status!=='pending').length;pr.dataset.st=done?(ok===false?'bad':'ok'):'warn';pr.textContent=done?`${r.name} ${ok===false?'had misses':r.stopped?'stopped':'finished'}`:`Running ${r.name} · ${ix}/${steps.length}`;
 $('#run-h').textContent=done?`TEST RUN · ${r.name} finished`:`TEST RUN · ${r.name} · step ${Math.min(ix+1,steps.length)} of ${steps.length}`;
 const pass=exp.filter(x=>got[x.label]&&got[x.label].status==='pass').length;
 $('#score').innerHTML=`<div class="sh"><b>${done?(ok===false?'Some checks failed':'All checks passed'):'Checking…'} · ${pass}/${exp.length}</b><span class="mono">${esc(r.name)} · ${(r.elapsed||0).toFixed?r.elapsed.toFixed(1):r.elapsed} s</span></div>
 <ul>${exp.map(x=>{const g=got[x.label],c=!g?(done?'no':'wait'):g.status==='pass'?'ok':'no';return`<li class="${c}"><i></i><span>${esc(x.label)}</span><em>${g?(g.t!=null?g.t+' s':'')+' '+esc(g.status):'…'}</em></li>`}).join('')}</ul>`;
 if(done){const b=$(`[data-sc="${r.name}"]`);if(b){b.classList.remove('run');b.classList.add(ok===false?'no':'ok')}}else setTimeout(liveRun,1000)}
async function liveScenarios(){let list=[];try{list=await API('/api/scenarios')}catch(e){return}
 list=list.filter(x=>!(!HAS.k8s&&/^k8s|^kube/.test(x.name))&&!(!HAS.teleport&&/teleport/.test(x.name)));  // a scenario for a part this cluster does not have is not offered (issue 1055)
 const grp=n=>/^k8s|^kube/.test(n)?['Kubernetes','k8s']:/^jira/.test(n)?['Jira','mgmt']:/^auth|login|teleport|munge|cert/.test(n)?['Access','access']:/slurm|drain|job|sched|queue|ctld|dbd|lab/.test(n)?['Slurm','control']:['Hardware','mgmt'];
 const G={};list.forEach(s=>{const [g,c]=grp(s.name);(G[g]=G[g]||{c,l:[]}).l.push(s)});
 $('#lines').innerHTML=Object.entries(G).map(([g,{c,l}])=>`<div class="ln" data-s="--c:var(--${c})"><b>${g}</b><span class="chips2">${l.map(s=>`<button class="sc" data-sc="${esc(s.name)}" title="${esc(s.description||'')}">${esc(s.name)}</button>`).join('')}</span></div>`).join('')}
if(window.LIVE){RE.classList.add('live');{const b=$('.brand');if(b){b.title='Back to the main page';b.onclick=()=>{location.href='/'}}}liveCluster(LIVEDATA);livePoll();SI(livePoll,2000);liveScenarios();liveRun();
 {const b=$('.brand');if(b){const t=document.createElement('span');t.className='livetag';t.textContent='LIVE';t.title='Reading the real workbench cluster';b.appendChild(t)}}}
else{const b=$('.brand');if(b){const t=document.createElement('span');t.className='livetag demo';t.textContent='SAMPLE';t.title='No workbench API here: sample data, simulated live';b.appendChild(t)}}
$('#p-run').onclick=()=>{};$('#p-att').onclick=()=>{const a=attention()[0];if(a)select(a[3],true)};


/* ---------- size + loop ---------- */
function resize(){const r=stage.getBoundingClientRect();VW=Math.max(1,r.width);VH=Math.max(1,r.height);renderer.setSize(VW,VH,false);composer.setSize(VW,VH);bloom.resolution.set(VW,VH);ASP=VW/VH;placeCamera()}
addEventListener('resize',()=>{resize();homeView()});
/* ---------- two themes: Studio (2.5D) and Cartoon (cel shaded, ink lines, bouncy) ---------- */
const INK=0x241c3a;
const GRAD=(()=>{const d=new Uint8Array([105,105,105,255,190,190,190,255,255,255,255,255]);const t=new THREE.DataTexture(d,3,1);t.minFilter=t.magFilter=THREE.NearestFilter;t.needsUpdate=true;return t})();
/* cartoon palettes: rack, rack trim, server, plinths, mesh, cables, walls, handles, floor, background, accent, highlight */
const PALS={candy:{n:'Candy',c:[0x6f8dff,0x2f3a7a,0x4b5bb0,0x9b8cff,0x5a6fd6,0x3a2f6b,0xfff1e0,0xffd23f,0xffe6c4],bg:['#ffd1e6','#ffe9c9','#c7e2ff'],a:'#ff4f9a',h:'#ffe066'},
 mint:{n:'Mint',c:[0x3fbf9f,0x1f5c50,0x2e8c76,0xffb27a,0x2a9e85,0x274b45,0xfdfaf0,0xff7a59,0xf3ecd8],bg:['#d4f5e8','#fff6dd','#ffe1d2'],a:'#ff7a59',h:'#b8f2dc'},
 sunset:{n:'Sunset',c:[0xff7a5c,0x6b2c3a,0xc94f55,0xffc15e,0xe0604f,0x4a2433,0xfff4e6,0x4fc3f7,0xffe2c2],bg:['#ffd3b5','#ffbfcb','#cdbcff'],a:'#7c5cff',h:'#ffd36b'},
 ocean:{n:'Ocean',c:[0x2fa8d8,0x173d5c,0x23739e,0x7ee0d0,0x2389b8,0x1d3550,0xf2fbff,0xffd166,0xe2f3fa],bg:['#bfe9ff','#e6f9ff','#d3f5e8'],a:'#ff6b8b',h:'#ffe48a'},
 retro:{n:'Retro',c:[0xb48cff,0x3d2a6b,0x7d5cc9,0x5ce1e6,0x9670e8,0x2e2150,0xfff7fb,0xff5fa2,0xfff0c9],bg:['#ffe0f0','#e9e0ff','#c8fbff'],a:'#ff5fa2',h:'#c8fbff'},
 mono:{n:'Ink',c:[0xe9e4d8,0x3a3a3a,0x8f8b82,0xd8d2c4,0xb5b0a4,0x2b2b2b,0xffffff,0xff5a36,0xf6f2e9],bg:['#f7f4ec','#f1ece0','#e9e3d4'],a:'#ff5a36',h:'#ffe2a8'}};
const PKEYS=[MAT.cab,MAT.cabDark,MAT.srv,MAT.dark,MAT.mesh,MAT.rubber,MAT.wall,MAT.handle];let PALK='candy';
const PAL=new Map([[MAT.app,0xffffff],...PKEYS.map((m,i)=>[m,PALS.candy.c[i]])]);
const TOON=new Map();
function toonOf(m){if(TOON.has(m))return TOON.get(m);let c;if(PAL.has(m))c=new THREE.Color(PAL.get(m));else{c=m.color.clone();const h={};c.getHSL(h);c.setHSL(h.h,Math.min(1,h.s*1.3+.12),Math.min(.9,.34+h.l*1.05))}
 const keep=m.map&&m.map!==BRUSH&&m.map!==MESH&&m.map!==TILE?m.map:null;
 const t=new THREE.MeshToonMaterial({color:c,gradientMap:GRAD,map:keep,emissive:m.emissive,emissiveIntensity:m.emissiveIntensity,emissiveMap:m.emissiveMap,side:m.side});TOON.set(m,t);return t}
let FLOOR=null,FLOORT=null;scene.traverse(m=>{if(m.isMesh&&!m.material.transparent&&m.geometry.parameters&&m.geometry.parameters.width===41.4&&m.geometry.parameters.height===25.4)FLOOR=m});
const HULL=new THREE.MeshBasicMaterial({color:INK,side:THREE.BackSide});
const HULLT={value:.085};HULL.onBeforeCompile=sh=>{sh.uniforms.hullT=HULLT;sh.vertexShader='uniform float hullT;\n'+sh.vertexShader.replace('#include <begin_vertex>','vec3 transformed=position+normal*hullT;')};
const SWAP=[],HULLS=[];
scene.traverse(m=>{if(!m.isMesh||m.isSprite)return;const mm=m.material;if(Array.isArray(mm)||!mm.isMeshStandardMaterial||mm.transparent)return;
 if(m===FLOOR&&!FLOORT)FLOORT=new THREE.MeshToonMaterial({color:0xffe6c4,gradientMap:GRAD});SWAP.push([m,mm]);
 const P=m.geometry.parameters||{};const big=P.width!=null?Math.max(P.width,P.height||0,P.depth||0):P.radiusTop!=null?Math.max(P.height,P.radiusTop):P.radius!=null?P.radius*2:0;
 if(m!==FLOOR&&big>=.35&&!P.path){const h=new THREE.Mesh(m.geometry,HULL);h.raycast=()=>{};h.castShadow=false;h.visible=false;m.add(h);HULLS.push(h)}});
const SKY=document.createElement('canvas');SKY.width=1024;SKY.height=640;const SKYT=new THREE.CanvasTexture(SKY);SKYT.colorSpace=THREE.SRGBColorSpace;
function paintSky(p){const g=SKY.getContext('2d'),w=SKY.width,h=SKY.height,gr=g.createLinearGradient(0,0,w,h);gr.addColorStop(0,p.bg[0]);gr.addColorStop(.5,p.bg[1]);gr.addColorStop(1,p.bg[2]);g.fillStyle=gr;g.fillRect(0,0,w,h);
 for(let y=0;y<h;y+=18)for(let x=(y/18%2)*9;x<w;x+=18){const r=1+2.2*(y/h);g.fillStyle='rgba(255,255,255,.45)';g.beginPath();g.arc(x,y,r,0,7);g.fill()}SKYT.needsUpdate=true}
function toonSign(text,p){return canvasTex(1024,102,(c,w,h)=>{c.clearRect(0,0,w,h);c.font='800 52px "Inter", sans-serif';const tw=c.measureText(text).width;c.fillStyle='#241c3a';c.beginPath();c.roundRect(14,14,tw+44,h-20,18);c.fill();c.fillStyle=p.h;c.beginPath();c.roundRect(6,6,tw+44,h-20,18);c.fill();c.lineWidth=5;c.strokeStyle='#241c3a';c.stroke();c.fillStyle='#241c3a';c.textBaseline='middle';c.fillText(text,28,h/2-4)})}
function setPalette(k){const p=PALS[k]||PALS.candy;PALK=k in PALS?k:'candy';PKEYS.forEach((m,i)=>{PAL.set(m,p.c[i]);const t=TOON.get(m);if(t)t.color.set(p.c[i])});if(FLOORT)FLOORT.color.set(p.c[8]);
 paintSky(p);SIGNS.forEach(S=>{if(S.toon)S.toon.dispose();S.toon=toonSign(S.text,p);if(THEME==='toon'){S.m.map=S.toon;S.m.needsUpdate=true}});
 const b=RE.style;b.setProperty('--tA',p.a);b.setProperty('--tH',p.h);b.setProperty('--tR','#'+new THREE.Color(p.c[0]).getHexString());if(THEME==='toon')outline.visibleEdgeColor.set(p.a);if(THEME==='toon')SIGNS.forEach(S=>{S.m.map=S.toon;S.m.needsUpdate=true});
 ROOT.querySelectorAll('#palpop [data-pal]').forEach(e=>e.classList.toggle('on',e.dataset.pal===PALK));try{localStorage.setItem('wb-pal',PALK)}catch(e){}}
const STUDIO_BG=new THREE.Color(BG);const TILES=[];scene.traverse(m=>{if(m.isMesh&&m.material&&m.material.map===TILE)TILES.push(m)});let THEME='toon';
const EDGEM=[];
/* ---------- themes ----------
 each: ui (light/dark panels), mat (std | toon | basic | clay), colours for [rack, rack trim, server, plinth, mesh, cables, walls, handles, floor] + app bodies,
 outlines (hull), edge lines, background, light, bloom, and a body class for the 2D parts */
const THEMES={
 studio:{n:'Studio',d:'Dark 2.5D, brushed metal',ui:'dark',mat:'std',edge:[0xdfe6f2,.16],bg:BG,tone:1,exp:1.22,bloom:.38,tiles:1,acc:0x6ff0de,sw:['#2a2e35','#6ff0de','#0a0b0e']},
 toon:{n:'Cartoon',d:'Bold colours, ink lines, bouncy',ui:'light',cls:'toon',mat:'toon',hull:[INK,.085],edge:[INK,.9],bg:'sky',bloom:.18,motion:1,sw:['#6f8dff','#ff4f9a','#ffe066']},
 term:{n:'Terminal',d:'Green phosphor screen, wireframe and glow',ui:'dark',cls:'term',mat:'lambert',c:[0x0b4a26,0x03160a,0x06301a,0x041f0f,0x08381e,0x1a7a40,0x052812,0x3dff8a,0x010804],app:0x073a1d,edge:[0x5dffa0,.95],bg:'crt',floor:'termgrid',bloom:.95,noshadow:1,acc:0x3dff8a,sw:['#020d06','#3dff8a','#0b3d1f']}
};
const MS={};
function genColor(t,m){const c=m.color.clone(),h={};c.getHSL(h);
 if(t.mat==='basic'||t.mat==='lambert'){const f=new THREE.Color(t.app);f.lerp(new THREE.Color(0xffffff),Math.min(.12,h.l*.2));return f}
 if(t.mat==='clay')return c.setHSL(h.h,Math.min(.45,h.s*.6+.08),Math.min(.86,.55+h.l*.5));
 return c.setHSL(h.h,Math.min(1,h.s*1.3+.12),Math.min(.9,.34+h.l*1.05))}
function matFor(k,m,isFloor){const t=THEMES[k];if(t.mat==='std')return m;if(k==='toon')return isFloor?FLOORT:toonOf(m);
 const C=MS[k]||(MS[k]=new Map()),key=isFloor?'__floor':m;if(C.has(key))return C.get(key);
 const idx=PKEYS.indexOf(m);let col=isFloor?new THREE.Color(t.c[8]):idx>=0&&t.c?new THREE.Color(t.c[idx]):m===MAT.app&&t.app!=null?new THREE.Color(t.app):genColor(t,m);
 const keep=m.map&&m.map!==BRUSH&&m.map!==MESH&&m.map!==TILE&&t.mat!=='basic'&&t.mat!=='lambert'?m.map:null;let out;
 if(t.mat==='basic')out=new THREE.MeshBasicMaterial({color:col,map:isFloor&&t.floor?floorTex(t.floor):null});
 else if(t.mat==='lambert')out=new THREE.MeshLambertMaterial({color:col,map:isFloor&&t.floor?floorTex(t.floor):null,emissive:isFloor?0x000000:col.clone().multiplyScalar(.35)});
 else if(t.mat==='clay')out=new THREE.MeshStandardMaterial({color:col,roughness:1,metalness:0,map:keep,emissive:m.emissive,emissiveIntensity:m.emissiveIntensity,envMapIntensity:.25});
 else out=new THREE.MeshToonMaterial({color:col,gradientMap:t.n==='Paper'?GRAD2:GRAD,map:keep,emissive:m.emissive,emissiveIntensity:m.emissiveIntensity});
 C.set(key,out);return out}
const GRAD2=(()=>{const d=new Uint8Array([150,150,150,255,255,255,255,255]);const t=new THREE.DataTexture(d,2,1);t.minFilter=t.magFilter=THREE.NearestFilter;t.needsUpdate=true;return t})();
const FTX={};
function floorTex(kind){if(FTX[kind])return FTX[kind];const t=canvasTex(512,512,(g,w,h)=>{if(kind==='bpgrid'){g.fillStyle='#15438c';g.fillRect(0,0,w,h);g.strokeStyle='rgba(234,243,255,.18)';g.lineWidth=1;for(let i=0;i<=w;i+=32){g.beginPath();g.moveTo(i,0);g.lineTo(i,h);g.stroke();g.beginPath();g.moveTo(0,i);g.lineTo(w,i);g.stroke()}g.strokeStyle='rgba(234,243,255,.4)';g.lineWidth=2;g.strokeRect(0,0,w,h)}
 else{g.fillStyle='#010a04';g.fillRect(0,0,w,h);g.strokeStyle='rgba(61,255,138,.35)';g.lineWidth=2;for(let i=0;i<=w;i+=64){g.beginPath();g.moveTo(i,0);g.lineTo(i,h);g.stroke();g.beginPath();g.moveTo(0,i);g.lineTo(w,i);g.stroke()}}});t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(10,6);return FTX[kind]=t}
const BGX={};
function bgTex(kind){if(kind==='sky')return SKYT;if(BGX[kind])return BGX[kind];const c=document.createElement('canvas');c.width=1024;c.height=640;const g=c.getContext('2d'),w=c.width,h=c.height;
 if(kind==='bp'){g.fillStyle='#0f3a78';g.fillRect(0,0,w,h);for(let i=0;i<w;i+=16){g.strokeStyle=i%80?'rgba(200,225,255,.07)':'rgba(200,225,255,.16)';g.beginPath();g.moveTo(i,0);g.lineTo(i,h);g.stroke()}for(let i=0;i<h;i+=16){g.strokeStyle=i%80?'rgba(200,225,255,.07)':'rgba(200,225,255,.16)';g.beginPath();g.moveTo(0,i);g.lineTo(w,i);g.stroke()}
  g.strokeStyle='rgba(234,243,255,.5)';g.lineWidth=2;g.strokeRect(18,18,w-36,h-36);g.strokeRect(w-300,h-96,282,78);g.fillStyle='rgba(234,243,255,.75)';g.font='600 18px "JetBrains Mono",monospace';g.fillText('WORKBENCH · CLUSTER A',w-288,h-64);g.font='14px "JetBrains Mono",monospace';g.fillText('SHEET 1/1 · SCALE 1:50 · REV C',w-288,h-38)}
 else if(kind==='crt'){const gr=g.createRadialGradient(w/2,h*.45,40,w/2,h/2,w*.7);gr.addColorStop(0,'#04180c');gr.addColorStop(1,'#000');g.fillStyle=gr;g.fillRect(0,0,w,h);g.fillStyle='rgba(61,255,138,.05)';g.font='14px "JetBrains Mono",monospace';for(let y=24;y<h;y+=22)for(let x=10;x<w;x+=120)if(Math.random()<.35)g.fillText(['sinfo','squeue','0x'+Math.floor(Math.random()*65535).toString(16),'OK','200','scontrol','up'][Math.floor(Math.random()*7)],x+Math.random()*40,y)}
 else if(kind==='clay'){const gr=g.createRadialGradient(w/2,h*.45,60,w/2,h/2,w*.75);gr.addColorStop(0,'#f6f0e8');gr.addColorStop(1,'#e2d8cc');g.fillStyle=gr;g.fillRect(0,0,w,h)}
 else if(kind==='pixel'){const gr=g.createLinearGradient(0,0,0,h);gr.addColorStop(0,'#7ec8ff');gr.addColorStop(1,'#c9f0ff');g.fillStyle=gr;g.fillRect(0,0,w,h);g.fillStyle='rgba(255,255,255,.9)';[[120,90],[640,140],[860,60],[300,210]].forEach(([x,y])=>{for(const [dx,dy,ww] of [[0,16,96],[16,0,56],[24,32,72]])g.fillRect(x+dx,y+dy,ww,16)})}
 else if(kind==='paper'){g.fillStyle='#efe6d2';g.fillRect(0,0,w,h);for(let i=0;i<9000;i++){g.fillStyle=`rgba(${Math.random()<.5?'120,95,70':'255,255,255'},${Math.random()*.05})`;g.fillRect(Math.random()*w,Math.random()*h,Math.random()*3+1,1)}
  g.fillStyle='rgba(95,158,160,.18)';g.beginPath();g.ellipse(w*.12,h*.85,220,120,-.3,0,7);g.fill();g.fillStyle='rgba(217,140,106,.16)';g.beginPath();g.ellipse(w*.9,h*.15,240,110,.4,0,7);g.fill()}
 const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;return BGX[kind]=t}
function signFor(k,text){const t=THEMES[k];if(k==='studio'||k==='noc')return null;if(k==='toon')return null;
 const key='s_'+k+text;if(BGX[key])return BGX[key];return BGX[key]=canvasTex(1024,102,(c,w,h)=>{c.clearRect(0,0,w,h);
  if(k==='blueprint'){c.strokeStyle='rgba(234,243,255,.9)';c.lineWidth=3;c.font='600 50px "JetBrains Mono",monospace';const tw=c.measureText(text).width;c.strokeRect(6,10,tw+40,h-22);c.fillStyle='#eaf3ff';c.textBaseline='middle';c.fillText(text,26,h/2-1)}
  else if(k==='term'){c.font='700 50px "JetBrains Mono",monospace';c.fillStyle='#3dff8a';c.shadowColor='#3dff8a';c.shadowBlur=14;c.textBaseline='middle';c.fillText('> '+text+'_',10,h/2)}
  else{const ink=k==='paper'?'#5b4636':k==='clay'?'#6b5a52':'#1b1b2f',bgc=k==='paper'?'#f6d9a8':k==='clay'?'#f7d27a':'#ffcc33';c.font=(k==='pixel'?'700 46px "JetBrains Mono",monospace':'800 52px "Inter", sans-serif');const tw=c.measureText(text).width;
   if(k!=='clay'){c.fillStyle=k==='paper'?'rgba(91,70,54,.35)':ink;c.fillRect(14,14,tw+44,h-20)}c.fillStyle=bgc;if(k==='clay'){c.beginPath();c.roundRect(6,6,tw+44,h-18,30);c.fill()}else c.fillRect(6,6,tw+44,h-20);
   if(k==='pixel'){c.lineWidth=5;c.strokeStyle=ink;c.strokeRect(6,6,tw+44,h-20)}c.fillStyle=ink;c.textBaseline='middle';c.fillText(text,28,h/2-4)}})}
function isLight(){return THEMES[THEME].ui==='light'}
function SWAPM(mesh,m){return matFor(THEME,m,false)}
function setTheme(k,save=true){if(!THEMES[k])k='toon';THEME=k;const t=THEMES[k],toon=k==='toon';
 RE.className=RE.className.replace(/\bth-\S+|\btoon\b|\bclay\b|\bvox\b|\bpaper\b|\bbp\b|\bnoc\b|\bterm\b/g,'').trim();(t.cls||'').split(' ').filter(Boolean).forEach(c=>RE.classList.add(c));RE.classList.add('th-'+k);
 SWAP.forEach(([m,a])=>m.material=matFor(k,a,m===FLOOR));HULLS.forEach(h=>h.visible=!!t.hull);if(t.hull){HULL.color.set(t.hull[0]);HULLT.value=t.hull[1]}TILES.forEach(m=>m.visible=!!t.tiles);
 EDGEM.forEach(e=>{e.color.set((t.edge||[0xdfe6f2,0])[0]);e.opacity=(t.edge||[0,0])[1];e.visible=e.opacity>0});
 scene.background=typeof t.bg==='string'?bgTex(t.bg):new THREE.Color(t.bg);renderer.toneMapping=t.tone?THREE.ACESFilmicToneMapping:THREE.NoToneMapping;renderer.toneMappingExposure=t.exp||1;
 renderer.shadowMap.enabled=!t.noshadow;scene.traverse(m=>{if(m.material&&!Array.isArray(m.material))m.material.needsUpdate=true});
 bloom.strength=t.bloom??.3;const acc=toon?PALS[PALK].a:t.acc;outline.visibleEdgeColor.set(acc);Object.assign(outline,t.ui==='light'?{edgeStrength:6,edgeGlow:0,edgeThickness:1}:{edgeStrength:3.2,edgeGlow:k==='noc'||k==='term'?1.2:.7,edgeThickness:1.4});
 SIGNS.forEach(S=>{S.m.map=toon&&S.toon?S.toon:(signFor(k,S.text)||S.studio);S.m.needsUpdate=true});
 const L=t.ui==='light',TM=k==='term';LANES.forEach(z=>{const zone=z.hex===HEX.control||z.hex===HEX.k8s||z.svc;z.m.material.opacity=zone?(L?.32:TM?.12:.12):(L?Math.min(.22,z.a*4):TM?z.a*1.6:z.a);z.m.material.color.setHex(L&&z.hex===HEX.control&&!z.svc?HEX.cpu:z.hex);z.e.material.color.set(L?new THREE.Color(z.hex).multiplyScalar(.55):TM?new THREE.Color(0x3dff8a):new THREE.Color(z.hex).multiplyScalar(1.3));z.e.material.opacity=L?.95:.45;z.cm.color.set(L?new THREE.Color(z.hex===HEX.control&&!z.svc?HEX.cpu:z.hex).multiplyScalar(.75):TM?new THREE.Color(0x3dff8a):new THREE.Color(z.hex));z.cm.opacity=zone?(L?1:TM?.85:.8):0});
 DECALS.forEach(d=>{if(L&&!d.light)d.light=d.mk(true);d.m.material.map=L?d.light:d.dark;d.m.material.needsUpdate=true});if(DIVM){DIVM.color.set(L?0x241c3a:TM?0x3dff8a:0x9aa3b5);DIVM.opacity=L?.6:.35}
 const pr=t.pixel||Math.min(devicePixelRatio,2);renderer.setPixelRatio(pr);composer.setPixelRatio(pr);if(typeof resize==='function'&&VW>1)resize();
 if(toon)setPalette(PALK);else{const bs=RE.style;bs.setProperty('--tA','#'+new THREE.Color(t.acc).getHexString());bs.setProperty('--tH',t.h||'#ffe066');bs.setProperty('--tR','#'+new THREE.Color(t.c?t.c[0]:0x6f8dff).getHexString())}
 const pb=$('#b-pal');if(pb)pb.style.display=toon?'':'none';const b=$('#b-theme');if(b)b.innerHTML=`<i data-s="background:linear-gradient(135deg,${t.sw[0]} 0 50%,${t.sw[1]} 50%)"></i>${t.n} ▾`;
 $$('#thpop [data-th]').forEach(e=>e.classList.toggle('on',e.dataset.th===k));if(typeof drawPanels==='function')drawPanels();if(save)try{localStorage.setItem('wb-theme',k)}catch(e){}}
{const c=ROOT.querySelector('.ctl'),b=document.createElement('button');b.id='b-theme';b.title='Change the look (T)';b.style.width='auto';b.style.padding='0 10px';c.prepend(b);
 const tp=document.createElement('div');tp.id='thpop';tp.innerHTML=Object.entries(THEMES).map(([k,t])=>`<button data-th="${k}"><span class="sw">${t.sw.map(v=>`<i data-s="background:${v}"></i>`).join('')}</span><span><b>${t.n}</b><small>${t.d}</small></span></button>`).join('');OV.appendChild(tp);
 b.onclick=e=>{e.stopPropagation();const r=b.getBoundingClientRect();tp.style.left=Math.min(innerWidth-300,r.left-120)+'px';tp.style.top=(r.bottom+8)+'px';tp.classList.toggle('on')};
 tp.onclick=e=>{const t=e.target.closest('[data-th]');if(t){setTheme(t.dataset.th);tp.classList.remove('on')}};addEventListener('click',e=>{if(!e.target.closest('#thpop'))tp.classList.remove('on')});
 const pb=document.createElement('button');pb.id='b-pal';pb.title='Cartoon colours';pb.setAttribute('aria-label','Cartoon colours');pb.innerHTML='<i></i>';c.prepend(pb);
 const pop=document.createElement('div');pop.id='palpop';pop.innerHTML=Object.entries(PALS).map(([k,p])=>`<button data-pal="${k}" title="${p.n}"><span>${[p.c[0],p.c[3],p.c[7]].map(v=>`<i data-s="background:#${new THREE.Color(v).getHexString()}"></i>`).join('')}</span>${p.n}</button>`).join('');OV.appendChild(pop);
 pb.onclick=e=>{e.stopPropagation();const r=pb.getBoundingClientRect();pop.style.left=Math.min(innerWidth-190,r.left-60)+'px';pop.style.top=(r.bottom+8)+'px';pop.classList.toggle('on')};
 pop.onclick=e=>{const t=e.target.closest('[data-pal]');if(t){setPalette(t.dataset.pal);drawPanels();pop.classList.remove('on')}};addEventListener('click',e=>{if(!e.target.closest('#palpop'))pop.classList.remove('on')})}
onKey(e=>{if((e.key==='t'||e.key==='T')&&!/INPUT|TEXTAREA/.test((ROOT.activeElement||{tagName:''}).tagName)){const ks=Object.keys(THEMES);setTheme(ks[(ks.indexOf(THEME)+1)%ks.length])}});
/* cartoon motion: springy squash on hover and select, idle bob on services, shake on faults */
const SPR={};function spring(id){return SPR[id]||(SPR[id]={v:0,x:1})}
function boing(id){if(id)spring(id).v-=.09}
/* ---------- Inside level: one card with the part's address, how to connect, and its full status ---------- */
const NIDX=n=>NODES.filter(m=>m.k===n.k).indexOf(n);
function nodeIP(n,net=141){const i=NIDX(n),b=n.k==='cpu'?0:n.k==='gpu'?100:n.gpus?230:200;return`10.${net}.${b+Math.floor(i/254)}.${i%254+1}`}
const SIP={slurmrestd:2,bmc:12,bcm:10,jira:11,jirareal:14,gpuexp:22,dcgm:24,realgpu:25,prom:20,grafana:21,alert:23},AIP={login:254,teleport:30,jump:5,ctld:1,dbd:3,apisrv:40,kubectl:254};
const portOf=a=>{const m=/:(\d+)/.exec(a||'');return m?m[1]:''};
function flyInside(id){const o=OBJ[id];if(!o)return;if(o.kind==='node')return openRack(o.n.k,o.n.id,true);const t=new THREE.Box3().setFromObject(o.group).getCenter(new THREE.Vector3());t.y=Math.max(0,t.y-1.2);const yaw=o.kind==='node'?.32:cam.base,dist=HOMED/5.2,hw=dist*TH*ASP;t.add(new THREE.Vector3(Math.cos(yaw),0,-Math.sin(yaw)).multiplyScalar(hw*.32));fly({target:t,dist,yaw},800)}
const FOC=document.createElement('div');FOC.id='focus';stage.appendChild(FOC);['pointerdown','pointerup','dblclick','wheel'].forEach(ev=>FOC.addEventListener(ev,e=>e.stopPropagation()));
FOC.addEventListener('click',e=>{const c=e.target.closest('[data-copy]');if(c){navigator.clipboard?.writeText(c.dataset.copy).catch(()=>{});c.classList.add('ok');c.textContent='Copied';setTimeout(()=>{c.classList.remove('ok');c.textContent='Copy'},1200);e.stopPropagation()}
 const x=e.target.closest('[data-close]');if(x){select(null);fly({dist:HOMED/3.1},500)}});
let FID=null,FHTML='';
const cmdRow=(lab,cmd)=>`<div class="fc"><em>${lab}</em><code>${esc(cmd)}</code><button data-copy="${esc(cmd)}">Copy</button></div>`;
const kv=(k,v,c='')=>`<div class="fk"><em>${k}</em><span class="${c}">${v}</span></div>`;
function focusHTML(id){const o=OBJ[id];if(!o)return'';const st=o.kind==='client'?'ok':stOf(id);
 const head=(chip,col,name,sub,pill)=>`<div class="fh"><span class="fchip" data-s="--c:var(--${col})">${chip}</span><div><b>${esc(name)}</b><small>${esc(sub)}</small></div><span class="fpill" data-st="${st}">${esc(pill)}</span><button class="fx" data-close title="Close">×</button></div>`;
 if(o.kind==='node'){const n=o.n,ip=nodeIP(n),bmc=nodeIP(n,148),ni=NODES.indexOf(n),k8=n.k==='k8s',gl=n.gu?Math.round(sum(n.gu)/n.gu.length):null;
  return head(k8?'K8s':n.k.toUpperCase(),k8?'k8s':n.k,n.id,(k8?'Kubernetes node (KWOK)':'Slurm node')+` · ${n.cpus} CPUs · ${n.mem} GB${n.gpus?' · '+n.gpus+' GPUs':''}`,k8?(n.f.has('notready')?'NotReady':'Ready'):slurmSt(n))+
  `<div class="fs"><h5>Network</h5>${kv('IP address',`<span class=m>${ip}</span>`)}${kv('Hostname',`<span class=m>${n.id}.cluster</span>`)}${kv('BMC',`<span class=m>${bmc}</span> · Redfish via farm :${9000+ni}`)}${kv('Network','internalnet 10.141.0.0/16')}</div>
  <div class="fs"><h5>Connect</h5>${k8?cmdRow('kubectl',`kubectl describe node ${n.id}`):cmdRow('ssh',`ssh -J alice@10.141.255.254 alice@${ip}`)}${cmdRow('BMC',`curl -sk https://10.148.255.12:${9000+ni}/redfish/v1/Systems/1`)}${k8?'':cmdRow('Slurm',`scontrol show node ${n.id}`)}</div>
  <div class="fs"><h5>Status</h5>${kv('Power',n.power?'On':'Off',n.power?'ok':'bad')}${kv('Temperature',n.power?Math.round(n.temp)+' °C':'—',n.temp>=80?'bad':n.temp>=65?'warn':'')}${kv('CPU load',n.power?Math.round(n.cpu)+'%':'—')}${gl!=null?kv('GPU load',n.power?gl+'%':'—'):''}${kv('BCM',esc(n.bcm),n.bcm==='UP'?'ok':'warn')}${n.drain?kv('Drain reason',esc(n.drain),'warn'):''}${kv('Faults',n.f.size?[...n.f].map(esc).join(', '):'none',n.f.size?'bad':'')}${kv('Last BMC event',esc(n.ev))}</div>
  <div class="fs"><h5>Jobs</h5>${n.jobs.length?n.jobs.map(j=>`<div class="fj"><span class=m>#${j.id}</span><b>${esc(j.n)}</b><small>${esc(j.u)}</small></div>`).join(''):'<p class="fn">No jobs running.</p>'}</div>`}
 if(o.kind==='svc'){const sv=o.s,ip=`10.141.255.${SIP[sv.id]??'?'}`,port=portOf(sv.addr),q=sum(sv.b),e=sum(sv.eb);
  return head(sv.tag,sv.pl,sv.n,(sv.real?'real software':'simulated')+' · '+sv.pl,sv.mode?MODE[sv.mode]:'healthy')+
  `<div class="fs"><h5>Network</h5>${kv('IP address',`<span class=m>${ip}${port?':'+port:''}</span>`)}${kv('From this host',`<span class=m>${esc(sv.addr)}</span>`)}</div>
  <div class="fs"><h5>Connect</h5>${cmdRow('try it',sv.cmd)}${sv.paths.map(p=>`<div class="fp m">${esc(p)}</div>`).join('')}</div>
  <div class="fs"><h5>Status</h5>${kv('State',sv.mode?esc(MODE[sv.mode]):'healthy',sv.mode?'bad':'ok')}${kv('Requests',q+' a minute')}${kv('Errors',e+' a minute',e?'bad':'')}</div>`}
 const a=AC[id];if(a){const ip=a.ip||`10.141.255.${AIP[id]??'?'}`;return head(a.n.slice(0,4).toUpperCase(),a.pl,a.n,a.sub,a.down?'down':'up')+
  `<div class="fs"><h5>Network</h5>${kv('IP address',`<span class=m>${ip}</span>`)}${kv('From this host',`<span class=m>${esc(a.addr)}</span>`)}</div><div class="fs"><h5>Connect</h5>${cmdRow('command',a.cmd)}</div><div class="fs"><h5>Status</h5>${kv('State',a.down?'unreachable':'reachable',a.down?'bad':'ok')}</div>`}
 return''}
function focusId(){if(R2.k)return null;if(sel&&OBJ[sel]&&OBJ[sel].kind!=='pool'&&OBJ[sel].kind!=='node'&&!sel.startsWith('client-'))return sel;
 if(!ZT.on){const recent=performance.now()-ZP.t<6000,h=pickAt(recent?ZP.x:VW/2,recent?ZP.y:VH/2);if(h&&OBJ[h]&&(OBJ[h].kind==='svc'||OBJ[h].kind==='acc'))return h}
 let best=null,bd=260*260;for(const id in OBJ){const o=OBJ[id];if(o.kind==='pool'||o.kind==='client'||o.kind==='node'||!o.anchor)continue;PX.copy(o.anchor).project(camera);const x=(PX.x+1)/2*VW-VW/2,y=(1-PX.y)/2*VH-VH/2,d=x*x+y*y;if(d<bd){bd=d;best=id}}return best}
function placeFocus(lv){autoRack(lv);const id=lv===3?focusId():null;xray(id&&!DROP.length?id:null);if(!id){if(FID){FOC.classList.remove('on');FID=null;$$('.lb.fo').forEach(e=>e.classList.remove('fo'))}return}
 if(id!==FID){FID=id;FHTML='';FOC.classList.remove('on');void FOC.offsetWidth;FOC.classList.add('on');$$('.lb.fo').forEach(e=>e.classList.remove('fo'));IL[id]?.el.classList.add('fo')}
 const o=OBJ[id];PX.copy(o.anchor).project(camera);let x=(PX.x+1)/2*VW,y=(1-PX.y)/2*VH;const w=FOC.offsetWidth||320,h=FOC.offsetHeight||300;
 let left=x+40;if(left+w>VW-12)left=x-40-w;left=clamp(left,12,VW-w-12);const top=clamp(y-h/2,12,VH-h-12);FOC.style.transform=`translate(${left.toFixed(0)}px,${top.toFixed(0)}px)`}
/* x-ray: anything standing between the camera and the part you are inside fades away */
let TOPS=null;const TB=new THREE.Box3(),CD=new THREE.Vector3(),TV=new THREE.Vector3();
function topOf(g){while(g.parent&&g.parent!==scene)g=g.parent;return g}
function xray(id){if(!TOPS){TOPS=[];const seen=new Set();for(const k in OBJ){const g=topOf(OBJ[k].group);if(!seen.has(g)){seen.add(g);TOPS.push(g)}}}
 const keep=id?topOf(OBJ[id].group):null;if(!keep){TOPS.forEach(g=>{if(!g.visible)g.visible=true});return}
 camera.getWorldDirection(CD);const FC=new THREE.Box3().setFromObject(OBJ[id].group).getCenter(new THREE.Vector3());PX.copy(FC).project(camera);const ax=PX.x,ay=PX.y,ad=TV.copy(FC).sub(camera.position).dot(CD);
 for(const g of TOPS){if(g===keep){g.visible=true;continue}TB.setFromObject(g);let x0=1e9,y0=1e9,x1=-1e9,y1=-1e9,dmin=1e9;
  for(let i=0;i<8;i++){TV.set(i&1?TB.max.x:TB.min.x,i&2?TB.max.y:TB.min.y,i&4?TB.max.z:TB.min.z);dmin=Math.min(dmin,TV.clone().sub(camera.position).dot(CD));TV.project(camera);x0=Math.min(x0,TV.x);x1=Math.max(x1,TV.x);y0=Math.min(y0,TV.y);y1=Math.max(y1,TV.y)}
  const m=.08,cover=ax>x0-m&&ax<x1+m&&ay>y0-m&&ay<y1+m&&dmin<ad-.3;g.visible=!cover}}
function refreshFocus(){if(!FID)return;const h=focusHTML(FID);if(h!==FHTML){FHTML=h;setHTML(FOC,h)}}
SI(refreshFocus,500);
/* ---------- 2D rack: zoom into a rack and it unfolds flat, so every node is easy to pick ---------- */
const R2={k:null,n:null,sup:false};
const R2E=document.createElement('div');R2E.id='r2d';R2E.innerHTML='<div class="r2h"></div><div class="r2b"><div class="r2r"></div><div class="r2s"></div></div>';stage.appendChild(R2E);
['pointerdown','pointerup','dblclick'].forEach(ev=>R2E.addEventListener(ev,e=>e.stopPropagation()));
R2E.addEventListener('wheel',e=>{e.stopPropagation();e.preventDefault();if(e.deltaY>8&&!e.target.closest('.r2s')){closeRack(true)}else if(e.target.closest('.r2s'))R2E.querySelector('.r2s').scrollTop+=e.deltaY},{passive:false});
R2E.addEventListener('click',e=>{const sl=e.target.closest('[data-slot]');if(sl){R2.n=sl.dataset.slot;select('n-'+R2.n);renderRack();return}
 const c=e.target.closest('[data-copy]');if(c){navigator.clipboard?.writeText(c.dataset.copy).catch(()=>{});c.classList.add('ok');c.textContent='Copied';setTimeout(()=>{c.classList.remove('ok');c.textContent='Copy'},1200);return}
 const na=e.target.closest('[data-r2na]');if(na&&R2.n){nodeAct(R2.n,na.dataset.r2na);story(['n-'+R2.n]);renderRack();return}
 if(e.target.closest('[data-r2x]'))closeRack(true);if(e.target.closest('[data-r2pool]')){const k=e.target.closest('[data-r2pool]').dataset.r2pool;openRack(k,null,true)}});
function openRack(k,nid,flyTo){const o=OBJ['pool-'+k];if(!o)return;if(flyTo){const b=new THREE.Box3().setFromObject(o.group).expandByScalar(1);const f=fitDist(b,.8);f.yaw=.32;fly(f,700)}
 const was=R2.k;R2.k=k;R2.n=nid;if(nid)select('n-'+nid);else if(!sel||!sel.startsWith('n-')||N[sel.slice(2)].k!==k)select('pool-'+k);
 renderRack();if(!was){R2E.classList.remove('out');R2E.classList.add('on');stage.classList.add('flat')}}
function closeRack(zoomOut){if(!R2.k)return;R2.k=null;R2.n=null;R2.sup=true;R2E.classList.remove('on');R2E.classList.add('out');stage.classList.remove('flat');setTimeout(()=>R2E.classList.remove('out'),400);if(zoomOut)fly({dist:HOMED/2},600)}
function rackStep(d){const l=NODES.filter(n=>n.k===R2.k).reverse();let i=l.findIndex(n=>n.id===R2.n);i=clamp(i+d,0,l.length-1);R2.n=l[i].id;select('n-'+R2.n);renderRack()}
function autoRack(lv){if(lv<2){R2.sup=false;return}if(R2.k||R2.sup||anim||ZT.on)return;
 const recent=performance.now()-ZP.t<4000,px=recent?ZP.x:VW/2,py=recent?ZP.y:VH/2;const id=pickAt(px,py);if(!id)return;
 const k=id.startsWith('pool-')?id.slice(5):id.startsWith('n-')?N[id.slice(2)].k:null;if(!k)return;
 const o=OBJ['pool-'+k],b=POOLB[k]||(POOLB[k]=new THREE.Box3().setFromObject(o.group));let x0=1e9,y0=1e9,x1=-1e9,y1=-1e9;
 for(let i=0;i<8;i++){PX.set(i&1?b.max.x:b.min.x,i&2?b.max.y:b.min.y,i&4?b.max.z:b.min.z).project(camera);x0=Math.min(x0,PX.x);x1=Math.max(x1,PX.x);y0=Math.min(y0,PX.y);y1=Math.max(y1,PX.y)}
 if((y1-y0)>1.1)openRack(k,id.startsWith('n-')?id.slice(2):null,false)}
const POOLB={};
function renderRack(){if(!R2.k)return;const k=R2.k,l=NODES.filter(n=>n.k===k).reverse(),label=OBJ['pool-'+k].label,ok=l.filter(n=>nodeSt(n)==='ok').length;
 const hot=Math.max(...l.map(n=>n.power?n.temp:0)),jobs=l.reduce((a,n)=>a+n.jobs.length,0);
 setHTML(R2E.querySelector('.r2h'),`<span class="r2t" data-s="--c:var(--${k})">${k==='k8s'?'K8s':k.toUpperCase()}</span><div><b>${esc(label)}</b><small>rack front, flattened · ${l.length} nodes · ${ok} healthy · hottest ${Math.round(hot)}°C · ${jobs} job${jobs===1?'':'s'}</small></div>
  <nav>${POOLS.map(p=>`<button data-r2pool="${p}" class="${p===k?'on':''}">${p==='k8s'?'Kubernetes':p.toUpperCase()}</button>`).join('')}</nav><button class="r2x" data-r2x title="Back to 3D (Esc, or scroll out)">Back to 3D ✕</button>`);
 const slot=n=>{const st=nodeSt(n),gl=n.gu?sum(n.gu)/n.gu.length:null,on=n.id===R2.n;return`<button class="slot${n.gpus?' tall':''}${on?' on':''}" data-slot="${n.id}" data-st="${st}">
  <span class="led"></span><span class="nm"><b>${n.id}</b><small>${esc(k==='k8s'?(n.f.has('notready')?'NotReady':'Ready'):slurmSt(n))}</small></span>
  <span class="tp">${n.power?Math.round(n.temp)+'°':'off'}</span>
  <span class="bars"><span class="br"><em>cpu</em><u><i data-s="width:${n.power?n.cpu.toFixed(0):0}%"></i></u></span>${n.gu?`<span class="gpus">${n.gu.map(v=>`<i data-s="height:${n.power?Math.max(8,v).toFixed(0):4}%"></i>`).join('')}</span>`:''}</span>
  <span class="jb">${!n.power?'powered off':n.jobs.length?`<i class="jc" data-s="background:${jobHex(n.jobs[0].id)}"></i>#${n.jobs[0].id} `+esc(n.jobs[0].n)+' <small>'+esc(n.jobs[0].u)+'</small>':'<small>idle</small>'}</span></button>`};
 setHTML(R2E.querySelector('.r2r'),`<div class="cab"><div class="fans"><i></i><i></i></div><div class="blank"></div>${l.map(slot).join('')}<div class="blank"></div><div class="feet"></div></div>`);
 setHTML(R2E.querySelector('.r2s'),R2.n?focusHTML('n-'+R2.n).replace(/<button class="fx"[^>]*>×<\/button>/,'')+`<div class="fs"><h5>Break it</h5><div class="r2a">${(N[R2.n].k==='k8s'?[['notready','NotReady']]:[['off','Power off'],[N[R2.n].gpus?'xid':'heat',N[R2.n].gpus?'GPU XID 79':'Overheat'],['fan','Fan failure'],['drain','Drain']]).concat([['clear','Clear faults']]).map(([a,t])=>`<button data-r2na="${a}">${t}</button>`).join('')}</div></div>`
  :`<div class="r2e"><b>Pick a node</b><p>Click a slot in the rack, or use the ↑ ↓ keys. Its address, how to connect and its full status show up here.</p></div>`)}
SI(renderRack,700);
/* ---------- view control: one small compass; click for the next preset, hover for a few shortcuts ---------- */
const ORB=document.createElement('div');ORB.id='orbit';ORB.innerHTML=`<button class="cmp" title="Click: back to the standard angle · drag the model to turn it"><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="17"/><g id="ndl"><path d="M20 6 L23.5 20 L20 18 L16.5 20 Z" class="n"/><path d="M20 34 L23.5 20 L20 22 L16.5 20 Z" class="s"/></g></svg></button>
 <div class="more"><button data-pv="top" title="Look straight down">Top</button><button data-pv="iso" title="Standard angle">Iso</button><button data-pv="low" title="Low angle">Low</button><button data-pv="turn" title="Slowly circle the cluster">⟳</button></div>`;stage.appendChild(ORB);
['pointerdown','pointerup','dblclick','wheel','click'].forEach(ev=>ORB.addEventListener(ev,e=>e.stopPropagation()));
let spin=false;
function viewPreset(v){const P=THREE.MathUtils.degToRad(v==='top'?78:v==='low'?14:30),Y=v==='iso'?Math.PI/4:cam.yaw,op=cam.pitch,oy=cam.yaw;cam.pitch=P;cam.yaw=Y;const f=fitDist(homeBox,.96);cam.pitch=op;cam.yaw=oy;spin=false;ORB.querySelector('[data-pv=turn]').classList.remove('on');fly({target:f.target,dist:f.dist,pitch:P,yaw:v==='iso'?Math.PI/4:undefined},650)}
ORB.addEventListener('click',e=>{if(e.target.closest('.cmp'))return viewPreset('iso');const pv=e.target.closest('[data-pv]');if(!pv)return;const v=pv.dataset.pv;if(v==='turn'){spin=!spin;pv.classList.toggle('on',spin);return}viewPreset(v)});
function updOrbit(){const n=ROOT.getElementById('ndl');if(n)n.setAttribute('transform',`rotate(${(-THREE.MathUtils.radToDeg(cam.yaw)).toFixed(1)} 20 20)`);ORB.querySelector('.cmp').style.setProperty('--t',(1-(cam.pitch-PMIN)/(PMAX-PMIN)).toFixed(2))}
updOrbit();
/* ---------- search (Ctrl+K or /): jump to any node, IP, service, job, scenario or command ---------- */
const QP=document.createElement('div');QP.id='qp';QP.innerHTML='<div class="qbox"><input id="qin" placeholder="Search nodes, IPs, services, jobs, scenarios, commands…" autocomplete="off" spellcheck="false"><div id="qres"></div><div class="qft"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> go</span><span><kbd>Esc</kbd> close</span></div></div>';OV.appendChild(QP);
let QI=0,QL=[];
function qItems(){const L=[];NODES.forEach(n=>L.push({k:'Node',t:n.id,s:`${nodeIP(n)} · ${n.k==='k8s'?'Kubernetes':n.k.toUpperCase()} · ${n.k==='k8s'?(n.f.has('notready')?'NotReady':'Ready'):slurmSt(n)}`,q:`${n.id} ${nodeIP(n)} ${nodeIP(n,148)} ${n.k}`,st:nodeSt(n),go:()=>select('n-'+n.id,true)}));
 SV.forEach(v=>L.push({k:'Service',t:v.n,s:`10.141.255.${SIP[v.id]??'?'}${portOf(v.addr)?':'+portOf(v.addr):''} · ${v.mode?MODE[v.mode]:'healthy'}`,q:`${v.n} ${v.tag} ${v.addr} 10.141.255.${SIP[v.id]}`,st:v.mode?'bad':'ok',go:()=>select('s-'+v.id,true)}));
 Object.entries(AC).filter(([id])=>OBJ[id]).forEach(([id,a])=>{const ip=a.ip||`10.141.255.${AIP[id]??'?'}`;L.push({k:'Access',t:a.n,s:`${ip} · ${a.sub}`,q:`${a.n} ${a.sub} ${a.addr} ${ip}`,st:a.down?'bad':'ok',go:()=>select(id,true)})});
 NODES.forEach(n=>n.jobs.forEach(j=>L.push({k:'Job',t:`#${j.id} ${j.n}`,s:`${j.u} · on ${n.id}`,q:`${j.id} ${j.n} ${j.u} ${n.id}`,st:'ok',go:()=>select('n-'+n.id,true)})));
 Object.keys(SC).forEach(nm=>L.push({k:'Scenario',t:nm,s:'run it on the model',q:'scenario run play '+nm,go:()=>play(nm)}));
 Object.entries(THEMES).forEach(([k,t])=>L.push({k:'Look',t:t.n,s:t.d,q:'theme look '+t.n,go:()=>setTheme(k)}));
 [['Fleet view','fleet clusters zoom out all',()=>fleetView()],['Whole cluster','home overview zoom out',()=>home()],['Collapse or expand the health panel','panel health left',()=>setRail('l',!$('#app').classList.contains('lc'))],['Collapse or expand the traffic panel','panel traffic right',()=>setRail('r',!$('#app').classList.contains('rc'))],['Collapse or expand the test run dock','panel dock test run',()=>setDock(!$('#app').classList.contains('dc'))],['Top view','camera top down plan',()=>viewPreset('top')],['Clear every fault','reset clear faults',()=>NODES.forEach(n=>nodeAct(n.id,'clear'))],['Keyboard and mouse help','help shortcuts keys',()=>help(true)]].forEach(([t,q,go])=>L.push({k:'Command',t,s:'',q,go}));
 return L}
function qRender(){const v=$('#qin').value.trim().toLowerCase(),all=qItems();QL=v?all.map(it=>{const h=(it.t+' '+it.q+' '+it.s).toLowerCase();let sc=h.startsWith(v)?3:it.t.toLowerCase().includes(v)?2:h.includes(v)?1:v.split(/\s+/).every(w=>h.includes(w))?.5:0;return[sc,it]}).filter(x=>x[0]>0).sort((a,b)=>b[0]-a[0]).map(x=>x[1]).slice(0,12):all.filter(it=>it.k==='Node'||it.k==='Service').slice(0,10);
 QI=clamp(QI,0,Math.max(0,QL.length-1));$('#qres').innerHTML=QL.length?QL.map((it,i)=>`<button class="qr${i===QI?' on':''}" data-qi="${i}"><em data-st="${it.st||''}">${it.k}</em><b>${esc(it.t)}</b><small>${esc(it.s)}</small></button>`).join(''):'<p class="qn">Nothing matches. Try a node name, an IP like 10.141.0.2, a job number or “scenario”.</p>'}
function qOpen(){QP.classList.add('on');$('#qin').value='';QI=0;qRender();setTimeout(()=>$('#qin').focus(),20)}
function qClose(){QP.classList.remove('on');$('#qin').blur()}
function qGo(i){const it=QL[i];if(!it)return;qClose();it.go()}
$('#qin').addEventListener('input',()=>{QI=0;qRender()});
$('#qin').addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Escape')qClose();else if(e.key==='ArrowDown'){e.preventDefault();QI=Math.min(QL.length-1,QI+1);qRender()}else if(e.key==='ArrowUp'){e.preventDefault();QI=Math.max(0,QI-1);qRender()}else if(e.key==='Enter')qGo(QI)});
QP.addEventListener('click',e=>{const r=e.target.closest('[data-qi]');if(r)return qGo(+r.dataset.qi);if(e.target===QP)qClose()});
onKey(e=>{const typing=/INPUT|TEXTAREA|SELECT/.test((ROOT.activeElement||{tagName:''}).tagName);if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();qOpen()}else if(!typing&&e.key==='/'){e.preventDefault();qOpen()}else if(!typing&&(e.key==='?'||e.key==='F1')){e.preventDefault();help(!HL.classList.contains('on'))}else if(e.key==='Escape'&&HL.classList.contains('on')){help(false);e.stopImmediatePropagation()}},true);
{const b=document.createElement('button');b.id='b-search';b.innerHTML='<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><span>Search</span><kbd>Ctrl K</kbd>';b.onclick=qOpen;$('#crumb').after(b)}
/* ---------- help ---------- */
const HL=document.createElement('div');HL.id='help';HL.innerHTML=`<div class="hbox"><button class="hx" aria-label="Close">×</button><h2>How to use workbench</h2>
<div class="hg"><section><h3>Mouse</h3><dl><dt>Click</dt><dd>select a part</dd><dt>Drag</dt><dd>turn and tilt the view</dd><dt>Right-drag</dt><dd>pan (or Shift-drag)</dd><dt>Scroll</dt><dd>zoom where the pointer is</dd><dt>Double-click</dt><dd>zoom one level in</dd></dl></section>
<section><h3>Zoom levels</h3><dl><dt>Fleet</dt><dd>every cluster as one plate</dd><dt>Overview</dt><dd>areas and health counts</dd><dt>Area</dt><dd>every part with its status</dd><dt>Detail</dt><dd>live numbers; racks unfold flat in 2D</dd><dt>Inside</dt><dd>address, how to connect, full status</dd></dl></section>
<section><h3>Keys</h3><dl><dt>Ctrl K or /</dt><dd>search anything</dd><dt>Esc</dt><dd>back one step</dd><dt>0</dt><dd>whole cluster</dd><dt>+ −</dt><dd>zoom</dd><dt>Q E</dt><dd>turn 90° (Shift: 15°)</dd><dt>R F</dt><dd>tilt</dd><dt>↑ ↓</dt><dd>next node in a rack</dd><dt>[ ]</dt><dd>collapse the side panels</dd><dt>T</dt><dd>next look</dd><dt>?</dt><dd>this help</dd></dl></section>
<section><h3>Try it</h3><ol><li>Click <b>cn003</b> in Nodes, then <b>Overheat</b>.</li><li>Watch the alarm, the beacon and the Jira ticket appear.</li><li>Pick a scenario in Test run and read the scorecard.</li><li>Press Ctrl K and type <b>10.141.100.1</b>.</li></ol></section></div></div>`;OV.appendChild(HL);
function help(on){HL.classList.toggle('on',on)}HL.addEventListener('click',e=>{if(e.target===HL||e.target.closest('.hx'))help(false)});
{const b=document.createElement('button');b.id='b-help';b.title='Help (?)';b.setAttribute('aria-label','Help');b.textContent='?';b.onclick=()=>help(true);ROOT.querySelector('.ctl').appendChild(b)}
/* first visit: one short hint */
try{if(!localStorage.getItem('wb-seen')){const t=document.createElement('div');t.id='hint1';t.innerHTML='Drag to turn · scroll to zoom · <kbd>Ctrl K</kbd> to search · <kbd>?</kbd> for help';stage.appendChild(t);setTimeout(()=>t.classList.add('out'),9000);setTimeout(()=>t.remove(),9800);localStorage.setItem('wb-seen','1')}}catch(e){}
/* ---------- 1. the room's mood: the edge of the view warms with the worst state ---------- */
const MOOD=document.createElement('div');MOOD.id='mood';stage.insertBefore(MOOD,$('#labels'));
function updMood(att){const w=att.some(a=>a[0]==='bad'||a[0]==='off')?'bad':att.length?'warn':'ok';if(MOOD.dataset.st!==w)MOOD.dataset.st=w}
/* ---------- 2. alert bubbles: when a part breaks, a card pops out from it into the free space ---------- */
const BUBS=[];const BL=document.createElement('div');BL.id='bubs';stage.appendChild(BL);
function bubble(id,title,text,st){if(!OBJ[id]||!OBJ[id].anchor||(window.REPLAY&&REPLAY.on))return;const old=BUBS.find(b=>b.id===id);if(old){old.el.remove();BUBS.splice(BUBS.indexOf(old),1)}
 while(BUBS.length>=4){const b=BUBS.shift();b.el.remove()}const el=document.createElement('div');el.className='bub';el.dataset.st=st;el.innerHTML=`<b>${esc(title)}</b><span>${esc(text)}</span>`;el.onclick=()=>select(id,true);
 el.addEventListener('pointerdown',e=>e.stopPropagation());BL.appendChild(el);BUBS.push({id,el,t0:performance.now()})}
function placeBubbles(now){for(let i=BUBS.length-1;i>=0;i--){const b=BUBS[i],age=now-b.t0;if(age>7500){b.el.classList.add('out');if(age>8200){b.el.remove();BUBS.splice(i,1)}continue}
  PX.copy(OBJ[b.id].anchor).project(camera);const x=(PX.x+1)/2*VW,y=(1-PX.y)/2*VH,dx=x-VW/2,dy=y-VH/2,d=Math.hypot(dx,dy)||1,off=Math.min(150,40+d*.25);
  let bx=x+dx/d*off,by=y+dy/d*off-30-i*6;const w=b.el.offsetWidth||220,h=b.el.offsetHeight||50;bx=clamp(bx-w/2,8,VW-w-8);by=clamp(by-h/2,8,VH-h-60);
  b.el.style.transform=`translate(${bx.toFixed(0)}px,${by.toFixed(0)}px)`;b.el.style.setProperty('--lx',(x-bx).toFixed(0)+'px');b.el.style.setProperty('--ly',(y-by).toFixed(0)+'px')}}
/* ---------- 3. events + replay: a 5-minute strip; drag back to watch it again ---------- */
const EVT=[],SNAP=[],LAST={};window.REPLAY={on:false,t:0,save:null};
const snapNow=()=>({t:Date.now(),n:NODES.map(n=>({power:n.power,temp:n.temp,f:[...n.f],drain:n.drain,bcm:n.bcm,ev:n.ev,cpu:n.cpu,gu:n.gu?[...n.gu]:null,jobs:n.jobs.map(j=>({...j}))})),
 s:SV.map(v=>({mode:v.mode,b:[...v.b],eb:[...v.eb]})),a:Object.fromEntries(Object.entries(AC).map(([k,v])=>[k,!!v.down])),mem:ST.mem,feed:ST.feed.slice(0,14)});
function applySnap(p){NODES.forEach((n,i)=>{const q=p.n[i];if(!q)return;Object.assign(n,{power:q.power,temp:q.temp,f:new Set(q.f),drain:q.drain,bcm:q.bcm,ev:q.ev,cpu:q.cpu,gu:q.gu?[...q.gu]:null,jobs:q.jobs.map(j=>({...j}))})});
 SV.forEach((v,i)=>{const q=p.s[i];if(q){v.mode=q.mode;v.b=[...q.b];v.eb=[...q.eb]}});for(const k in p.a)if(AC[k])AC[k].down=p.a[k];ST.mem=p.mem;ST.feed=p.feed.slice()}
function logEvent(id,txt,st){EVT.push({t:Date.now(),id,txt,st});if(EVT.length>400)EVT.shift();if(id&&(st==='bad'||st==='warn'||st==='off'))bubble(id,nameOf(id),txt,st==='off'?'bad':st);renderTL()}
function watchStates(){if(REPLAY.on)return;const ids=[...NODES.map(n=>'n-'+n.id),...SV.map(v=>'s-'+v.id),...Object.keys(AC).filter(id=>OBJ[id])];
 for(const id of ids){const st=stOf(id);if(LAST[id]===undefined){LAST[id]=st;continue}if(st!==LAST[id]){const was=LAST[id];LAST[id]=st;logEvent(id,st==='ok'?'back to normal':(why(id)||st).replace(/^\S+ · /,'').slice(0,90),st==='ok'&&was?'ok':st)}}
 SNAP.push(snapNow());const cut=Date.now()-300000;while(SNAP.length&&SNAP[0].t<cut)SNAP.shift()}
SI(watchStates,1000);
const TL=document.createElement('div');TL.id='tline';TL.innerHTML='<button id="tl-live" title="Back to live">● LIVE</button><div class="trk"><div class="ticks"></div><div class="mk"></div><div class="ph"></div></div><div id="tl-txt"></div>';stage.appendChild(TL);
['pointerdown','dblclick','wheel'].forEach(ev=>TL.addEventListener(ev,e=>e.stopPropagation()));
const TRK=TL.querySelector('.trk');TL.querySelector('.ticks').innerHTML=Array.from({length:6},(_,i)=>`<i data-s="left:${i*20}%"><span>${i===5?'now':(5-i)+' min'}</span></i>`).join('');
function tAt(x){const r=TRK.getBoundingClientRect();return Date.now()-300000*(1-clamp((x-r.left)/r.width,0,1))}
function xOf(t){return clamp(1-(Date.now()-t)/300000,0,1)*100}
function renderTL(){const now=Date.now();TL.querySelector('.mk').innerHTML=EVT.filter(e=>now-e.t<300000).map((e,i)=>`<b data-ti="${EVT.indexOf(e)}" data-st="${e.st}" data-s="left:${xOf(e.t).toFixed(2)}%" title="${new Date(e.t).toLocaleTimeString()} · ${esc(e.id?nameOf(e.id):'')} ${esc(e.txt)}"></b>`).join('');
 const last=EVT[EVT.length-1];$('#tl-txt').innerHTML=REPLAY.on?`<span class="rp">Replaying ${fmtAgo(REPLAY.t)}</span>`:last?`<span data-st="${last.st}">${esc(last.id?nameOf(last.id)+' · ':'')}${esc(last.txt)}</span><small>${fmtAgo(last.t)}</small>`:'<small>No events yet. Break something to see it here.</small>';
 TL.querySelector('.ph').style.left=(REPLAY.on?xOf(REPLAY.t):100)+'%';TL.classList.toggle('rp',REPLAY.on)}
const fmtAgo=t=>{const s=Math.round((Date.now()-t)/1000);return s<5?'just now':s<60?s+' s ago':Math.floor(s/60)+' min '+(s%60)+' s ago'};
SI(renderTL,1000);
function replayAt(t){if(!SNAP.length)return;if(!REPLAY.on){REPLAY.on=true;REPLAY.save=snapNow()}REPLAY.t=Math.max(t,SNAP[0].t);let p=SNAP[0];for(const q of SNAP){if(q.t<=REPLAY.t)p=q;else break}applySnap(p);renderHUD();renderTL()}
function goLive(){if(!REPLAY.on)return;REPLAY.on=false;applySnap(REPLAY.save);REPLAY.save=null;renderHUD();renderTL()}
let tlDrag=false;TRK.addEventListener('pointerdown',e=>{tlDrag=true;TRK.setPointerCapture(e.pointerId);const m=e.target.closest('[data-ti]');replayAt(m?EVT[+m.dataset.ti].t:tAt(e.clientX))});
TRK.addEventListener('pointermove',e=>{if(tlDrag)replayAt(tAt(e.clientX))});TRK.addEventListener('pointerup',()=>tlDrag=false);
$('#tl-live').onclick=goLive;onKey(e=>{if(e.key==='Escape'&&REPLAY.on){goLive();e.stopImmediatePropagation()}},true);
/* ---------- 5. jobs: one colour per job, the same on the model, the rack and the list ---------- */
function jobColor(id){const h=((+id||0)*137.508)%360;return new THREE.Color().setHSL(h/360,.75,.6)}
const jobHex=id=>'#'+jobColor(id).getHexString();
/* ---------- fleet: zoom out past the whole cluster and it becomes one plate among the fleet ---------- */
const FLEET=[{id:'here',name:window.LIVE?(location.hostname||'this cluster'):'Cluster A',x:-1,z:1,here:true}];
const FLEETG=new THREE.Group();scene.add(FLEETG);
const FGT=canvasTex(512,512,(g,W,H)=>{g.clearRect(0,0,W,H);g.strokeStyle='rgba(255,255,255,.55)';g.lineWidth=2;g.strokeRect(1,1,W-2,H-2);g.strokeStyle='rgba(255,255,255,.18)';g.lineWidth=1;for(let i=64;i<W;i+=64){g.beginPath();g.moveTo(i,0);g.lineTo(i,H);g.stroke();g.beginPath();g.moveTo(0,i);g.lineTo(W,i);g.stroke()}});
FGT.wrapS=FGT.wrapT=THREE.RepeatWrapping;FGT.repeat.set(8,8);
const FGM=new THREE.MeshBasicMaterial({map:FGT,transparent:true,opacity:0,depthWrite:false,toneMapped:false,color:0x8a93a6});const fground=flat(480,480,FGM,-.95);fground.position.set(-1,-.95,1);fground.raycast=()=>{};FLEETG.add(fground);
/* the slots around this cluster: where more clusters go when the fleet grows */
const SLOTM=new THREE.LineDashedMaterial({color:0x8a93a6,dashSize:1.6,gapSize:1.1,transparent:true,opacity:0});
[[-1-50,1],[-1+50,1],[-1,1-34],[-1,1+34]].forEach(([x,z])=>{const g=new THREE.BufferGeometry().setFromPoints([[-21,-13],[21,-13],[21,13],[-21,13],[-21,-13]].map(([a,b])=>new THREE.Vector3(x+a,-.9,z+b)));const l=new THREE.Line(g,SLOTM);l.computeLineDistances();FLEETG.add(l)});
const FB={};FLEET.forEach(c=>{FB[c.id]=label('fleet-'+c.id,'',new THREE.Vector3(c.x,9,c.z),'g fleet');FB[c.id].el.style.pointerEvents='auto';FB[c.id].el.addEventListener('pointerdown',e=>e.stopPropagation());FB[c.id].el.addEventListener('click',e=>{e.stopPropagation();home()})});
function fleetView(){const p=cam.pitch;fly({target:new THREE.Vector3(-1,0,1),dist:HOMED*2.7,yaw:Math.PI/4,pitch:THREE.MathUtils.degToRad(34)},800);select(null)}
function renderFleet(){const sl=NODES.filter(n=>n.k!=='k8s'),okN=NODES.filter(n=>nodeSt(n)==='ok').length,okS=SV.filter(s=>!s.mode).length,att=attention().length;
 FLEET.forEach(c=>{const st=att?(attention().some(a=>a[0]==='bad'||a[0]==='off')?'bad':'warn'):'ok';FB[c.id].el.dataset.st=st;
  FB[c.id].el.firstChild.innerHTML=`<i data-s="--c:var(--${st})"></i><b>${esc(c.name)}</b> <small data-s="display:inline">${window.LIVE?'live':'sample'} · ${okN}/${NODES.length} nodes · ${okS}/${SV.length} services${att?` · ${att} alarm${att>1?'s':''}`:''}</small>`})}
SI(renderFleet,1000);renderFleet();
function tickFleet(){const z=HOMED/cam.dist,v=clamp((1.05-z)/.45,0,1);FGM.opacity=v*.55;SLOTM.opacity=v*.6;const L=isLight();FGM.color.set(L?0x5a5070:THEME==='term'?0x3dff8a:0x8a93a6);SLOTM.color.copy(FGM.color);fground.visible=v>.01}
/* zoom ladder: shows which level of detail you are on, click to jump */
const LADDER=document.createElement('div');LADDER.id='ladder';LADDER.innerHTML=['Fleet','Overview','Area','Detail','Inside'].map((t,i)=>`<button data-l="${i-1}"><i></i><span>${t}</span></button>`).join('')+'<div id="lvtoast"></div>';stage.appendChild(LADDER);['pointerdown','pointerup','dblclick','wheel'].forEach(ev=>LADDER.addEventListener(ev,e=>e.stopPropagation()));
LADDER.querySelectorAll('button').forEach(b=>b.onclick=e=>{e.stopPropagation();const l=+b.dataset.l;if(l===-1)return fleetView();if(l===0)return home();const z=[1,2,3.1,5][l];if(l===3&&sel&&OBJ[sel])return flyInside(sel);fly({dist:HOMED/z},600)});
const LVTXT={'-1':'Fleet · every cluster you run, side by side',0:'Overview · the whole cluster at a glance',1:'Area · names, status and live panels',2:'Detail · live numbers on every part',3:'Inside · address, how to connect, full status'};let lvT=0;
function onLevel(lv){LADDER.querySelectorAll('button').forEach(b=>b.classList.toggle('on',+b.dataset.l===lv));FLEETG.visible=true;const t=$('#lvtoast');t.textContent=LVTXT[lv]||'';t.classList.remove('show');void t.offsetWidth;t.classList.add('show')}
stage.addEventListener('dblclick',e=>{const r=stage.getBoundingClientRect(),p=groundAt(e.clientX-r.left,e.clientY-r.top);if(!p)return;const lv=levelOf(HOMED/cam.dist);if(lv>=3)return;const r2=stage.getBoundingClientRect(),hit=pickAt(e.clientX-r2.left,e.clientY-r2.top);if(lv===2&&hit&&!hit.startsWith('client-')&&!hit.startsWith('pool-')){select(hit);return flyInside(hit)}fly({target:p,dist:HOMED/[2,3.1,5][lv]},650)});
/* illustrated edges: thin ink lines on the crisp corners of every solid block */
{const EM=new THREE.LineBasicMaterial({color:0xdfe6f2,transparent:true,opacity:.16});EDGEM.push(EM);const add=[];
 scene.traverse(m=>{if(!m.isMesh||m.material===HULL||m.material.transparent||!m.geometry||m.isSprite)return;const g=m.geometry;if(!g.parameters)return;const P=g.parameters;
  const big=P.width!=null?Math.max(P.width,P.height||0,P.depth||0):P.radiusTop!=null?P.height:0;if(big<.5)return;add.push(m)});
 add.forEach(m=>{const l=new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry,35),EM);l.raycast=()=>{};m.add(l)})}
/* build-in: each block drops into place, one after another (skipped when morphing in from the 2D map) */
const DROP=[];if(!(FROM2D&&!reduced)){let k=0;const seen=new Set();for(const id in OBJ){let g=OBJ[id].group;while(g.parent&&g.parent!==scene)g=g.parent;if(seen.has(g))continue;seen.add(g);DROP.push({g,y:g.position.y,d:180+k*55});g.position.y+=9;k++}}
let T0=performance.now();{let pk='candy';try{pk=localStorage.getItem('wb-pal')||'candy'}catch(e){}setPalette(pk)}{let t=null;try{t=localStorage.getItem('wb-theme')}catch(e){}const pol=FEED&&FEED.pageTheme?FEED.pageTheme():'light';setTheme(default3dTheme(t,pol),false)}
try{const appEl=$('#app'),nat=RE.classList.contains('native'),tight=nat&&RE.clientWidth<1500;  // inside the page the scene needs the width: compact rails until the visitor opens one
 appEl.style.transition='none';
 for(const [k,c] of [['l','lc'],['r','rc']]){const v=localStorage.getItem('wb-rail-'+k);if(v==='1'||(v===null&&tight))appEl.classList.add(c)}
 setDock(dockCollapsed(localStorage.getItem('wb-dock'),nat),false);
 void appEl.offsetWidth;appEl.style.transition=''}catch(e){}
resize();{const hv=homeView();if(FROM2D&&!reduced){const tv=topView();cam.target.copy(tv.target);cam.dist=tv.dist;cam.yaw=tv.yaw;cam.base=tv.yaw;cam.pitch=tv.pitch;placeCamera()}else{cam.target.copy(hv.target);cam.dist=hv.dist*1.25;placeCamera();fly(hv,1600);if(anim)anim.home=true}}
drawPanels();SI(drawPanels,1000);
renderHUD();$('#load').remove();
if(FROM2D&&!reduced){visuals(performance.now());placeLabels();composer.render()}
const ease=t=>t<.5?4*t*t*t:1-(-2*t+2)**3/2;
let lastFrame=0;
function loop(now){if(!RUN)return;
 if(now-lastInput>2500&&!anim&&!drag&&now-lastFrame<32){requestAnimationFrame(loop);return}lastFrame=now;  // untouched for 2.5 s: 30 frames a second is plenty, and it halves what the GPU does while you only watch (issue 1055)
 tickZoom();tickFleet();if(spin&&!anim&&!drag){cam.yaw+=.0025;cam.base=cam.yaw;placeCamera();updOrbit()}if(anim){const t=Math.min(1,(now-anim.t0)/anim.dur),k=ease(t);cam.target.lerpVectors(anim.from.t,anim.to.t,k);cam.dist=anim.from.d+(anim.to.d-anim.from.d)*k;cam.yaw=anim.from.y+(anim.to.y-anim.from.y)*k;cam.pitch=anim.from.p+(anim.to.p-anim.from.p)*k;if(t>=1){const cb=anim.done;anim=null;placeCamera();if(cb)cb()}else placeCamera()}
 updOrbit();
 
 const zr=HOMED/cam.dist;bokeh.enabled=false;if(bokeh.enabled){bokeh.uniforms.focus.value=cam.dist;bokeh.uniforms.aperture.value=Math.min(.000035,(zr-2.2)*.00001)}
 {const d2=levelOf(zr)>=2;SCREENS.forEach(S=>{const m=S.m.material;m.opacity+=((d2?1:0)-m.opacity)*.15;S.m.visible=m.opacity>.02});}
 {const show=levelOf(zr)===1;PANELS.forEach(P=>{PX.copy(P.sp.position).project(camera);const near=Math.abs(PX.x)<.42&&Math.abs(PX.y)<.8;P.sp.material.opacity+=((show&&near?1:0)-P.sp.material.opacity)*.12;P.sp.visible=P.sp.material.opacity>.02})}
 if(DROP.length){for(let i=DROP.length-1;i>=0;i--){const D=DROP[i],t=clamp((now-T0-D.d)/650,0,1),k=1-Math.pow(1-t,3)*Math.cos(t*4.2);D.g.position.y=D.y+9*(1-Math.min(1.08,k));if(t>=1){D.g.position.y=D.y;DROP.splice(i,1)}}}
 if(!DROP.length){const toon=!!THEMES[THEME].motion&&!reduced,ts=now/1000;for(const id in OBJ){const o=OBJ[id];if(o.kind==='pool')continue;const g=o.group,U=g.userData;if(U.by==null){U.by=g.position.y;U.bx=g.position.x;U.sy=g.scale.y}
  const lift=(id===hov||id===sel)?(o.kind==='node'?0:.35):0,bob=toon&&o.kind==='svc'?Math.sin(ts*2.2+g.position.x*.7)*.08:0;g.position.y+=(U.by+lift+bob-g.position.y)*.2;
  const st=o.kind==='client'?'ok':stOf(id);g.position.x=U.bx+(toon&&(st==='bad'||st==='off'&&o.kind!=='node')?Math.sin(ts*38)*.05:0);
  if(toon&&o.kind!=='node'){const S=spring(id),tgt=id===hov?1.06:1;S.v+=(tgt-S.x)*.18;S.v*=.78;S.x+=S.v;g.scale.set(1/Math.sqrt(S.x),S.x,1/Math.sqrt(S.x))}else if(g.scale.y!==1)g.scale.set(1,1,1)}}
 placeBubbles(now);tickPulses(now);tickArcs(now);visuals(now);placeLabels();composer.render();if(RUN)requestAnimationFrame(loop)}
requestAnimationFrame(loop);
window.__wb={select,play,nodeAct,rotate,home,cam,OBJ,fly,homeBox,V:THREE.Vector3,H:()=>HOMED,stats:()=>{const i=renderer.info;return{geometries:i.memory.geometries,textures:i.memory.textures,programs:(i.programs||[]).length,pixelRatio:renderer.getPixelRatio(),width:renderer.domElement.width,height:renderer.domElement.height,objects:scene.children.length}}};

return {dispose(){RUN=false;if(anim&&anim.done){const cb=anim.done;anim=null;cb()}else anim=null;TIMERS.forEach(clearInterval);KEYS.abort();MO.disconnect();RO.disconnect();try{renderer.dispose();renderer.forceContextLoss()}catch(e){/* already gone */}},
 /* the page's shared choices (issue 1055): the part chosen on the 2D map or the list, a live request on a measured cable, the plane or link in focus */
 focus(id){QUIET=true;try{if(id&&OBJ[id]){if(id!==sel)select(id,true)}else if(sel)select(null)}finally{QUIET=false}},
 /* coordinated 2D <-> 3D camera morph (issue 1058) */
 enterFrom2d(focusId,dur=650){
  const hv=isoView();
  if(focusId&&OBJ[focusId]){
   QUIET=true;try{if(focusId!==sel)select(focusId,false)}finally{QUIET=false}
   const o=OBJ[focusId];
   if(o.kind==='node'||o.kind==='pool'){
    const k=o.kind==='node'?o.n.k:focusId.slice(5),nid=o.kind==='node'?o.n.id:null;
    const b=new THREE.Box3().setFromObject(OBJ['pool-'+k].group).expandByScalar(1);
    fly(viewAt(.32,PITCH,b,.8),dur,()=>{if(RUN&&sel===focusId){QUIET=true;try{openRack(k,nid,false)}finally{QUIET=false}}});
    return;
   }
   const t=new THREE.Box3().setFromObject(o.group).getCenter(new THREE.Vector3());t.y=Math.max(0,t.y-1.2);
   const yaw=Math.PI/4,dist=HOMED/5.2,hw=dist*TH*ASP;t.add(new THREE.Vector3(Math.cos(yaw),0,-Math.sin(yaw)).multiplyScalar(hw*.32));
   fly({target:t,dist,yaw,pitch:PITCH},dur);
   return;
  }
  fly(hv,dur);
 },
 tiltToFlat(dur=260){
  if(R2.k)closeRack(false);
  if(FID){FOC.classList.remove('on');FID=null;$$('.lb.fo').forEach(e=>e.classList.remove('fo'))}
  if(reduced||!RUN)return Promise.resolve();
  const tv=topView();
  return new Promise(res=>fly(tv,dur,res));
 },
 pulse(id,err=false){pulse(id,err)},
 emph(o={}){for(const k in EDGE){const e=EDGE[k];e.dim=!!((o.plane&&o.plane!==e.pl)||(o.cable&&o.cable!==k))}},
 syncPageTheme(pol){let t=null;try{t=localStorage.getItem('wb-theme')}catch(e){}const next=default3dTheme(t,pol);if(!t&&next!==THEME)setTheme(next,false)},
 cables:()=>Object.fromEntries(Object.entries(EDGE).map(([k,e])=>[k,{decl:e.decl,dim:e.dim,pl:e.pl}]))};
}
if(document.querySelector('script[src$="model3d/app.js"]'))mount(document,document.body);  // the standalone page
