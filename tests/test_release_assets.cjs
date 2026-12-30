'use strict';
// Regenerate after updating public assets: node tests/test_release_assets.cjs --write
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const assert=require('node:assert/strict'), test=require('node:test');
const root=path.resolve(__dirname,'../docs/cell-prep');
const worker=path.join(root,'sw.js'), source=fs.readFileSync(worker,'utf8');
const paths=JSON.parse(source.match(/const assets = (\[[^\]]+\])/)[1].replace(/,\s*\]/,']'));
const pins={};
for(const entry of paths){
  assert.match(entry,/^\.\/[\w.-]+(\?v=\d+)?$/);
  if(entry==='./index.html')continue;
  const name=entry.slice(2).split('?')[0], content=fs.readFileSync(path.join(root,name));
  assert.ok(content.length>0);
  pins[name]=crypto.createHash('sha256').update(content).digest('base64');
}
const updated=source.replace(/const fingerprints = \{[^}]*\};/,'const fingerprints = '+JSON.stringify(pins,null,2)+';');
if(process.argv.includes('--write'))fs.writeFileSync(worker,updated);
else test('worker asset fingerprints match the public static release',()=>{
  assert.equal(source,updated,'Run node tests/test_release_assets.cjs --write after changing a public asset.');
  const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
  assert.ok(html.includes('name="cell-prep-shell" content="'+source.match(/const cacheName = "([^"]+)"/)[1]+'"'));
  assert.equal(Object.keys(pins).length,paths.length-1);
});

if(!process.argv.includes('--write'))test('activation claims clients before retiring the previous offline cache',async()=>{
  const handlers={}, deleted=[];
  const cacheName=source.match(/const cacheName = "([^"]+)"/)[1];
  let claimed=false;
  require('node:vm').runInNewContext(source,{
    URL,
    self:{
      registration:{scope:'https://example.invalid/Lab-Note/cell-prep/'},
      addEventListener(name,handler){handlers[name]=handler;},
      clients:{async claim(){await Promise.resolve();claimed=true;}},
    },
    caches:{
      async keys(){return [cacheName,'cell-prep-shell-v7','unrelated-app'];},
      async delete(key){assert.ok(claimed,'old clients still depend on this cache');deleted.push(key);},
    },
  });
  let activation;
  handlers.activate({waitUntil(task){activation=task;}});
  await activation;
  assert.deepEqual(deleted,['cell-prep-shell-v7']);
});
