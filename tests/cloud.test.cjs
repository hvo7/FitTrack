const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const sandbox={window:{},Date,JSON,Object,String,Number,Math,isFinite,Promise};
vm.runInNewContext(fs.readFileSync(require.resolve('../cloud.js'),'utf8'),sandbox);
const {splitJson,foldPayloads}=sandbox.window.FTCloud;
const now=Date.parse('2026-11-24T18:00:00Z');
const plain=v=>JSON.parse(JSON.stringify(v));

test('large blobs split into parts under the 1 MiB document limit and rejoin exactly',()=>{
  const json=JSON.stringify({note:'é漢🙂'.repeat(200000)});
  const parts=splitJson(json);
  assert.ok(parts.length>1);
  assert.ok(parts.every(p=>Buffer.byteLength(p)<1048576));
  assert.equal(parts.join(''),json);
});
test('waiting step imports fold to the latest total and replace, never add',()=>{
  const before={'2026-11-23':{steps:9000,source:'apple-health',importedAt:'x'},'2026-10-01':{steps:5}};
  const out=plain(foldPayloads(before,['2026-11-23:10450,2026-11-24:6214','2026-11-24:300'],now));
  assert.equal(out['2026-11-23'].steps,10450);
  assert.equal(out['2026-11-24'].steps,6214);
  assert.equal(out['2026-10-01'].steps,5);
});
test('malformed, impossible, future and ancient step entries are skipped',()=>{
  const out=plain(foldPayloads(null,['2026-02-31:5,2026-11-30:5,2020-01-01:5,2026-11-24:999999,junk,2026-11-22:-4, 2026-11-21: 77 '],now));
  assert.deepEqual(Object.keys(out),['2026-11-21']);
  assert.equal(out['2026-11-21'].steps,77);
});
