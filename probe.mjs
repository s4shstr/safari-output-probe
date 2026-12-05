import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {once} from 'node:events';
import assert from 'node:assert/strict';

// Each 100 ms block contains whole cycles of both target frequencies.
const rate=48000, n=rate/10;
function phases(pcm) {
  const masks=[];
  for(let off=0;off+n*2<=pcm.length;off+=n*2){
    const amps=[420,830].map(f=>{
      let x=0,y=0;
      for(let j=0;j<n;j++){const v=pcm.readInt16LE(off+j*2)/32768, a=j*2*Math.PI*f/rate; x+=v*Math.cos(a);y+=v*Math.sin(a);}
      return 2*Math.hypot(x,y)/n;
    });
    const mask=amps.reduce((m,a,i)=>m|(a>0.006?1<<i:0),0);
    if(masks.at(-1)?.mask===mask)masks.at(-1).blocks++;else masks.push({mask,blocks:1});
  }
  return masks.filter(r=>r.mask && r.blocks>=6).map(r=>r.mask);
}
if(process.argv[2]==='--self-test'){
  for(const [tones,expected] of [[[1,2,3],[1,2,3]],[[1,0,1],[1,1]],[[0,0,0],[]]]){
    const b=Buffer.alloc(3*rate*2);
    for(let i=0;i<3*rate;i++){const m=tones[Math.floor(i/rate)]; b.writeInt16LE(Math.round(1800*((m&1?Math.sin(2*Math.PI*420*i/rate):0)+(m&2?Math.sin(2*Math.PI*830*i/rate):0))),i*2);}
    assert.deepEqual(phases(b),expected);
  }
  console.log('PCM classifier: both tones, missing tone and silence checks passed');
}else{
  const html=readFileSync(new URL('index.html',import.meta.url));
  const server=createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(html);});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const driver='http://127.0.0.1:4444', elementKey='element-6066-11e4-a52e-4f735466cecf';
  async function wd(path,body,method=body?'POST':'GET'){
    const r=await fetch(driver+path,{method,signal:AbortSignal.timeout(90000),headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
    const {value}=await r.json();if(!r.ok||value?.error)throw Error('WebDriver: '+JSON.stringify(value));return value;
  }
  let path,rec;
  try{
    const {sessionId,capabilities}=await wd('/session',{capabilities:{alwaysMatch:{browserName:'Safari',platformName:'iOS','safari:useSimulator':true,'safari:deviceUDID':process.argv[2]}}});
    path='/session/'+sessionId;console.log('Browser:',capabilities.browserName,capabilities.browserVersion,capabilities.platformName);
    await wd(path+'/url',{url:`http://127.0.0.1:${server.address().port}/`});
    const button=await wd(path+'/element',{using:'css selector',value:'#play'});
    rec=spawn('sox',['-q','-t','coreaudio','BlackHole 2ch','-r','48000','-c','1','-b','16','-e','signed-integer','-L','-t','raw','-','trim','0','12'],{stdio:['ignore','pipe','inherit']});
    const chunks=[]; const closed=once(rec,'close');
    rec.stdout.on('data',c=>chunks.push(c));
    await Promise.race([once(rec.stdout,'data'),closed.then(()=>{throw Error('No loopback PCM');}),new Promise((_,reject)=>setTimeout(()=>reject(Error('Audio capture did not start')),10000).unref())]);
    await wd(path+'/element/'+button[elementKey]+'/click',{});
    const [exit]=await closed;assert.equal(exit,0,'Loopback capture failed');
    const result=phases(Buffer.concat(chunks));console.log('Measured phases (1=low, 2=high, 3=both):',result);
    assert.deepEqual(result,[1,2,3],'Expected distinct low, high, then simultaneous tones on the host output');
  }finally{
    rec?.kill();server.close();if(path)await wd(path,undefined,'DELETE');
  }
}
