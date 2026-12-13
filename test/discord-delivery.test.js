import test from 'node:test';
import assert from 'node:assert/strict';
import { deliverDiscordPost } from '../src/discord-schedule.js';
import { claimDueDiscordPosts, beginDiscordSend, settleDiscord } from '../src/db.js';
import pg from 'pg';

const post = { source:'target', slot:'live', body:'fixture', image_url:'fixture' };
function fixture(send, settle) {
  const client = { channels:{ fetch:async()=>({ isTextBased:()=>true, send }) } };
  return begin => deliverDiscordPost(client,post,{begin,settle});
}
test('two sends racing the fence produce one message',async()=>{
  let sends=0,owned=false;
  const run=fixture(async()=>({id:String(++sends)}),async()=>true);
  const begin=async()=>owned?false:(owned=true);
  assert.deepEqual((await Promise.all([run(begin),run(begin)])).sort(),['posted','stale']);
  assert.equal(sends,1);
});
test('unknown failures hold, confirmed missing permission allows plain text',async()=>{
  for(const status of [403,500,undefined]){
    let calls=0,result;
    const run=fixture(async body=>{
      calls++;
      if(body.files) throw Object.assign(Error(),{status,code:50013});
      return {id:'ok'};
    },async(_,r)=>{result=r;return true});
    await run(async()=>true);
    assert.equal(calls,status===403?2:1);
    if(status===403)assert.equal(result.messageId,'ok');
    else assert.equal(result.retry,false);
  }
});
test('a refused attempt is retryable, a lost acknowledgment never records a second settlement',async()=>{
  let calls=0;
  const run=fixture(async()=>({id:'accepted'}),async()=>{calls++;throw Error('lost')});
  await assert.rejects(run(async()=>true),/lost/);
  assert.equal(calls,1);
  await fixture(async()=>{throw Object.assign(Error(),{status:429})},async(_,r)=>{assert.ok(r.retry);return true})(async()=>true);
});
test('concurrent durable claims, expiry and fencing across both queues',{skip:!process.env.DRAWS_TEST_DATABASE_URL},async()=>{
  const url=new URL(process.env.DRAWS_TEST_DATABASE_URL);
  assert.equal(url.hostname,'127.0.0.1');
  assert.equal(url.pathname,'/draws_fixture');
  const schema='claimtest_'+process.pid;
  const db=new pg.Pool({connectionString:url.href,options:'-c search_path='+schema});
  try{
    await db.query('CREATE SCHEMA '+schema);
    for(const t of ['discord_posts','target_discord_posts']){
      await db.query(`CREATE TABLE ${t}(id int primary key,posted_at timestamptz,attempted_at timestamptz,
        claim_until timestamptz,claim_id uuid,attempts int default 0,due_at timestamptz default now(),
        channel_id text,body text,image_url text,message_id text,error text);
        INSERT INTO ${t}(id,channel_id,body) VALUES(1,'fixture','demo')`);
    }
    const first=(await Promise.all([claimDueDiscordPosts({db}),claimDueDiscordPosts({db})])).flat();
    assert.equal(first.length,2);
    assert.equal(new Set(first.map(p=>p.source)).size,2);
    await db.query("update discord_posts set claim_until=now()-interval '1 second'");
    const [fresh]=await claimDueDiscordPosts({db});
    assert.equal(await beginDiscordSend(first.find(p=>p.source==='walmart'),db),false);
    assert.ok(await beginDiscordSend(fresh,db));
    await db.query("update discord_posts set claim_until=now()-interval '1 second'");
    assert.deepEqual(await claimDueDiscordPosts({db}),[]);
    assert.ok(await settleDiscord(fresh,{messageId:'1'},db));
    assert.equal(await settleDiscord(fresh,{retry:true},db),false);
  } finally {await db.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await db.end()}
});
