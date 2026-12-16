import{createHash}from'node:crypto';
import{readdirSync,readFileSync,existsSync}from'node:fs';import{join}from'node:path';import{execFileSync}from'node:child_process';
function files(d){return readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(join(d,e.name)):[join(d,e.name)]);}
for(const f of files('extension').filter(f=>f.endsWith('.js')))execFileSync(process.execPath,['--check',f]);
const m=JSON.parse(readFileSync('extension/manifest.json'));if(m.manifest_version!==3)throw new Error('MV3 required');if(!m.permissions.includes('sidePanel')||m.side_panel.default_path!=='index.html')throw new Error('Native side panel is required');
const bg=readFileSync('extension/background.js','utf8');if(bg.includes('tabs.create'))throw new Error('The toolbar must not open a workspace tab');
const html=readFileSync('extension/index.html','utf8'),ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);if(new Set(ids).size!==ids.length)throw new Error('Duplicate HTML IDs');
const panel=readFileSync('extension/panel.js','utf8');for(const match of panel.matchAll(/\$\(['"]#([a-zA-Z0-9_-]+)['"]\)/g))if(!ids.includes(match[1])&&!['empty-add','exit-demo'].includes(match[1]))throw new Error('Missing sidebar control: '+match[1]);
for(const src of [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map(x=>x[1]))if(!existsSync('extension/'+src))throw new Error('Missing asset: '+src);
console.log('Syntax, native-sidebar manifest, no-workspace-tab and sidebar control checks passed.');

const meta=JSON.parse(readFileSync('extension/vendor/runtime-meta.json'));
const digest=f=>createHash('sha256').update(readFileSync(f)).digest('hex');
for(const [file,hash] of Object.entries(meta.sources))if(digest(file)!==hash)throw new Error('Agent source changed: run npm run build');
if(digest('extension/vendor/agent-sdk.js')!==meta.bundle)throw new Error('Agent bundle differs from build metadata');
if(m.version!==JSON.parse(readFileSync('package.json')).version)throw new Error('Package and manifest versions differ');
if(/windowId:/.test(bg))throw new Error('Side panels must open by tab ID');
if(html.includes('id="target-tabs"'))throw new Error('The tab picker must not return');
console.log('SDK bundle integrity, version and tab-specific panel checks passed.');
