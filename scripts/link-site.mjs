// Set public links locally after deployment. No network access, commits or pushes.
import {readFileSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root = new URL('../', import.meta.url);
const read = name => readFileSync(new URL(name,root),'utf8');
const [input, address] = process.argv.slice(2);
function fromGit() {
  let origin = '';
  try {
    origin = execFileSync('git',['remote','get-url','origin'],{cwd:fileURLToPath(root),encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  } catch {}
  const found = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)\/?$/i.exec(origin);
  if (!found) throw Error('Pass the GitHub owner and repo, e.g. node scripts/link-site.mjs OWNER/evowl');
  return found[1].replace(/\.git$/i,'');
}
const reset = input === '--reset';
const repo = reset ? '' : input || fromGit();
if (!reset && !/^[a-z\d][a-z\d-]*\/[a-z\d._-]+$/i.test(repo)) throw Error('Expected OWNER/REPO');
const [owner,project] = repo.split('/');
const pages = owner?.toLowerCase()+'.github.io';
const defaultURL = 'https://'+pages+'/'+(project?.toLowerCase()===pages?'':project+'/');
const site = reset ? '' : new URL(address || defaultURL).href.replace(/\/*$/,'/');
if (site && !/^https:\/\/[\w.-]+(?::\d+)?\/(?:[\w.-]+\/)*$/.test(site)) throw Error('Provide the HTTPS website root, without a query or fragment.');
const previous = JSON.parse(read('docs/repo.js').match(/window\.EVOWL_SITE = (".*");/)[1]);
const edits = new Map();
const film = url => url ? url+'#video' : 'docs/film/evowl.mp4';
const version = JSON.parse(read('extension/manifest.json')).version;
const zip = 'Evowl-'+version+'.zip';
const links = [
 [film(previous), film(site)],
 [(previous || 'docs/')+zip,(site || 'docs/')+zip],
];
for (const name of ['README.md','README.zh-CN.md','README.ja.md']) {
  let s=read(name);
  if(!s.includes(film(previous))) throw Error('Review the existing video links in '+name);
  for (const [before,after] of links) s=s.replaceAll(before,after);
  // Keep the explicit MP4 link separate from the full player.
  if(name==='README.md') s=s.replace(/\[Full video \(MP4\)\]\([^)]+\)/,'[Full video (MP4)]('+(site||'docs/')+'film/evowl.mp4)');
  edits.set(name,s);
}
edits.set('docs/repo.js','// Update with node scripts/link-site.mjs from the repository root.\nwindow.EVOWL_REPO = '+JSON.stringify(repo)+';\nwindow.EVOWL_SITE = '+JSON.stringify(site)+';\n');
edits.set('docs/index.html',read('docs/index.html').replace(/<meta property="og:image" content="[^"]*">/,'<meta property="og:image" content="'+site+'film/cover.jpg">'));
for (const [path,content] of edits) writeFileSync(new URL(path,root),content);
console.log(reset ? 'Restored local links.' : 'Linked '+repo+' to '+site);
console.log('Files changed locally. Review with git diff.');
