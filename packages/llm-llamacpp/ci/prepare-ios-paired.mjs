// Package-owned adapter for one physical Device Farm allocation with alternating signed apps.
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const addon = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const work = join(process.env.RUNNER_TEMP, 'ios-paired-prepare')
mkdirSync(work)
const output = join(work, 'normal-outputs.txt')
execFileSync(process.execPath, [join(addon, 'ci/prepare-mobile.mjs')], {
  cwd: addon,
  stdio: 'inherit',
  env: { ...process.env, GITHUB_OUTPUT: output }
})
const runs = JSON.parse(readFileSync(join(addon, 'ci/ios-paired-app-runs.json'), 'utf8'))
const bucket = process.env.MODEL_S3_BUCKET
const inputs = {}
for (const variant of ['baseline', 'candidate']) {
  const run = runs[variant]
  if (!/^[1-9][0-9]*$/.test(String(run))) throw new Error('Explicit signed-app run required')
  const key = `qvac-validation/ios-server/${run}/${variant}`
  const file = join(work, variant + '.json')
  execFileSync('aws', ['s3', 'cp', `s3://${bucket}/${key}.json`, file, '--only-show-errors'], {
    stdio: 'inherit'
  })
  const capture = JSON.parse(readFileSync(file, 'utf8'))
  if (
    capture.status !== 'passed' ||
    String(capture.run) !== String(run) ||
    capture.variant !== variant
  )
    throw new Error('Invalid signed app provenance: ' + variant)
  const url = execFileSync(
    'aws',
    ['s3', 'presign', `s3://${bucket}/${key}.ipa`, '--expires-in', '7200'],
    { encoding: 'utf8' }
  ).trim()
  console.log('::add-mask::' + url)
  inputs[variant] = { ...capture, url, file: `/tmp/qvac-ios-paired/${variant}.ipa` }
}
const test = readFileSync(join(addon, 'ci/ios-paired-appium-test.cjs'), 'utf8')
const setup = `
const fs=require('fs'),crypto=require('crypto');
const inputs=${JSON.stringify(inputs)};
fs.mkdirSync('/tmp/qvac-ios-paired',{recursive:true});
(async()=>{
 for(const p of Object.values(inputs)) {
  const res=await fetch(p.url);if(!res.ok)throw new Error('Cannot download signed IPA');
  const data=Buffer.from(await res.arrayBuffer());
  if(crypto.createHash('sha256').update(data).digest('hex')!==p.sha256)throw new Error('IPA hash mismatch');
  fs.writeFileSync(p.file,data);delete p.url;
 }
 fs.writeFileSync('tests/ios-pair-inputs.json',JSON.stringify(inputs));
 fs.writeFileSync('tests/app.test.js',Buffer.from('${Buffer.from(test).toString('base64')}','base64'));
 fs.appendFileSync('tests/wdio.config.devicefarm.js',\`
const qvacPriorAfter=exports.config.after;
exports.config.after=async function(...args){
 try{await qvacPriorAfter.apply(this,args)}finally{
  const fs=require('fs'),path=require('path');const dir=process.env.DEVICEFARM_LOG_DIR;
  const file=path.join(dir,'ios-paired-results.json');
  if(fs.existsSync(file)){const data=JSON.parse(fs.readFileSync(file,'utf8'));fs.appendFileSync(path.join(dir,'bare_console.log'),'\\\\nIOS_PAIRED_RESULT '+JSON.stringify(data)+'\\\\n');}
 }
};\`);
})().catch(e=>{console.error(e);process.exit(1)});
`
const command =
  "node -e \"$(printf '%s' '" + Buffer.from(setup).toString('base64') + '\' | base64 -d)"'
let normal = readFileSync(output, 'utf8')
const end = '\nPRESTAGE_EOF\n'
if (!normal.includes(end)) throw new Error('Missing normal model pre-stage output')
normal = normal.replace(end, '\n' + command + end)
appendFileSync(process.env.GITHUB_OUTPUT, normal)
// A single allocation retains the same UDID; installation/relaunch is inside the Appium test.
console.log('Prepared five alternating same-phone pairs with signed app SHA256 verification')
