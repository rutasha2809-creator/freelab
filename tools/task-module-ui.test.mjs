import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import http from 'node:http';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PWROOT);
const {PGlite}=await import(pathToFileURL(path.join(process.env.PGLITE_ROOT,'dist','index.js')).href);
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const db=new PGlite(),a='11111111-1111-4111-8111-111111111111',c='33333333-3333-4333-8333-333333333333';
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$; GRANT USAGE ON SCHEMA auth TO public; CREATE TABLE clients(id uuid PRIMARY KEY,owner_id uuid NOT NULL,name text,ended_at date); INSERT INTO clients VALUES ('${c}','${a}','CleanHub',null); ALTER TABLE clients ENABLE ROW LEVEL SECURITY; CREATE POLICY own ON clients FOR SELECT TO authenticated USING(owner_id=auth.uid()); GRANT SELECT ON clients TO authenticated;`);
await db.exec(await fs.readFile(path.join(repo,'sql/001_regular_tasks.sql'),'utf8'));
await db.query('SELECT set_config($1,$2,false)',['request.jwt.claim.sub',a]);await db.exec('SET ROLE authenticated');
let financeWrites=0, unexpectedNetwork=0;
const session={user:{id:a,email:'fixture@example.invalid',user_metadata:{display_name:'Test'}}};
const shim=`(()=>{const sess=${JSON.stringify(session)}; window.supabase={createClient:()=>({auth:{onAuthStateChange:()=>{},getSession:async()=>({data:{session:sess}}),signOut:async()=>({})},from:(table)=>{const send=async(method,args)=>await (await fetch('/fixture',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({table,method,args})})).json();const builder={select:()=>builder,order:()=>builder,range:(a,b)=>{builder.r=[a,b];return builder},then:(resolve,reject)=>send('select',builder.r).then(resolve,reject),insert:()=>send('write'),upsert:()=>send('write'),update:()=>send('write'),delete:()=>send('write')};return builder;},rpc:async(name,args)=>await (await fetch('/fixture',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,args})})).json()})}})();`;
const sqlCalls={fl_task_sync:['SELECT fl_task_sync()',[]],fl_task_save:['SELECT fl_task_save($1::uuid,$2::uuid,$3,$4,$5::smallint,$6::smallint,$7::date,$8,$9::time) AS id',['p_id','p_client_id','p_title','p_cadence','p_weekday','p_monthday','p_start','p_timezone','p_due_time']],fl_task_mode:['SELECT fl_task_mode($1,$2)',['p_id','p_mode']],fl_task_status:['SELECT fl_task_status($1,$2)',['p_id','p_status']]};
const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://127.0.0.1');
    if(url.pathname==='/fixture'){
      let data='';for await(const chunk of req)data+=chunk;const b=JSON.parse(data),args=b.args;
      let rows=[];
      if(b.name){const [query,fields]=sqlCalls[b.name]; rows=(await db.query(query,fields.map(k=>args?.[k]??null))).rows;}
      else if(b.method==='write'){financeWrites++;throw new Error('Forbidden finance fixture write');}
      else if(b.table==='clients')rows=[{id:c,name:'CleanHub',type:'oneoff',tasks_desc:'',currency:'RUB',plan_amount:null,plan_day:null,plan_date:null,is_demo:false,ended_at:null}];
      else if(b.table==='payments')rows=[];
      else if(['fl_task_templates','fl_task_occurrences'].includes(b.table)){
        rows=(await db.query('SELECT * FROM '+b.table)).rows.map(x=>({...x,due_date:x.due_date?.toISOString?.().slice(0,10)||x.due_date,start_date:x.start_date?.toISOString?.().slice(0,10)||x.start_date}));rows.sort((a,b)=>String(b.due_date||b.created_at).localeCompare(String(a.due_date||a.created_at)));rows=rows.slice(args[0],args[1]+1);
      }else throw new Error('Unexpected table');
      res.setHeader('content-type','application/json');res.end(JSON.stringify({data:rows,error:null}));return;
    }
    if(url.pathname==='/js/vendor/supabase.js'){res.setHeader('content-type','application/javascript');res.end(shim);return;}
    const file=path.resolve(repo,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)));if(!file.startsWith(repo+path.sep))throw new Error('Outside fixture');const ext=path.extname(file);const mime={'.html':'text/html;charset=utf-8','.js':'application/javascript','.css':'text/css;charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.webmanifest':'application/manifest+json'};res.setHeader('content-type',mime[ext]||'application/octet-stream');res.end(await fs.readFile(file));
  }catch(e){if(req.url==='/fixture'){res.setHeader('content-type','application/json');res.end(JSON.stringify({data:null,error:{message:e.message}}));}else{res.statusCode=404;res.end();}}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:process.env.CHROME,headless:true,args:['--disable-gpu']});
try {
 const page=await browser.newPage({viewport:{width:1360,height:850}});
 await page.route('**/*',async r=>r.request().url().startsWith(base)||r.request().url().startsWith('data:')?r.continue():(unexpectedNetwork++,r.abort()));
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base);await page.locator('#app').waitFor({state:'visible'});await page.locator('#flTaskDashboard').waitFor({state:'visible'});
 await page.locator('.navlink[data-view="tasks"]').click();await page.locator('#flTaskNew').click();
 await page.locator('#flTaskClient').selectOption(c);await page.locator('#flTaskTitle').fill('Test statement');await page.locator('#flTaskTime').fill('11:00');await page.locator('#flTaskForm button[type=submit]').click();
 await page.getByText('Test statement',{exact:true}).first().waitFor();assert.ok((await page.locator('#flTaskRows').innerText()).includes('11:00'));
 await page.locator('#flTaskRows [data-status="done"]').click();await page.locator('#flCount-done').waitFor();await page.waitForFunction(()=>document.querySelector('#flCount-done').textContent==='1');
 await page.locator('[data-fl-filter=done]').click();await page.locator('#flTaskRows [data-status="pending"]').waitFor();
 await page.locator('#flTaskRows [data-status="pending"]').click();await page.waitForFunction(()=>document.querySelector('#flCount-today').textContent==='1');
 await page.locator('#flTaskTemplates [data-mode=pause]').click();await page.waitForFunction(()=>document.querySelector('#flCount-skipped').textContent==='1');
 await page.locator('#flTaskTemplates [data-mode=resume]').click();await page.waitForFunction(()=>document.querySelector('#flCount-today').textContent==='1');
 await page.reload();await page.locator('.navlink[data-view="tasks"]').click();await page.waitForFunction(()=>document.querySelector('#flCount-today').textContent==='1');
 assert.equal((await db.query('SELECT count(*)::int AS n FROM fl_task_occurrences')).rows[0].n,1);
 await page.setViewportSize({width:390,height:844});await page.locator('#flTaskNew').click();await page.locator('#flTaskStart').waitFor({state:'visible'});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
 assert.equal(financeWrites,0);assert.equal(unexpectedNetwork,0);assert.deepEqual(errors,[]);
 console.log('PASS actual UI, authenticated synthetic DB, create, complete, restore, pause, resume, reload/no duplicates, mobile 390px, 0 finance writes/network requests');
}finally{await browser.close();await new Promise(r=>server.close(r));await db.close();}
