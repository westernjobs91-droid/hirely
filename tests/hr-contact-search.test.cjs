const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),{parseHTML}=require('linkedom');
function load(file,deps={}){const module={exports:{}};const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;vm.runInNewContext(js,{module,exports:module.exports,require:n=>deps[n]||require(n),URL,URLSearchParams,Response,AbortSignal,process:{env:{HUNTER_API_KEY:'secret'}},fetch:deps.fetch,console:{error(){},log(){}}});return module.exports}
const hr={value:'Jane.Smith@example.com',first_name:'Jane',last_name:'Smith',position:'HR Manager',confidence:92,verification:{status:'valid'},sources:[{uri:'https://example.com/old',still_on_page:false},{uri:'https://example.com/team',still_on_page:true}]};
function route({user=true,budget='reserved',used=0,emails=[hr],status=200,throws=false,charged=true}={}){
 const s={urls:[],reserved:0,released:0,charges:0};
 const db={rpc:async()=>{s.charges++;return{data:charged,error:null}}};
 const {POST}=load('app/api/extension/hunter-search/route.ts',{'next/server':{NextResponse:{json:(b,i)=>Response.json(b,i)}},'@/lib/server-auth':{authenticate:async()=>user?{db,user:{id:'u'}}:null},'@/lib/plans':{getEntitlements:async()=>({email_used:used,email_limit:5})},'@/lib/email-patterns':load('lib/email-patterns.ts'),'@/lib/provider-budget':{reserveProviderCredit:async()=>{s.reserved++;return budget},releaseProviderCredit:async()=>{s.released++}},fetch:async u=>{s.urls.push(new URL(u));if(throws)throw new Error('timeout');return Response.json({data:{domain:'example.com',emails}},{status})}});
 return{s,run:async b=>{const r=await POST(new Request('http://x',{method:'POST',body:JSON.stringify(b)}));return{status:r.status,...await r.json()}}};
}
const ask={domain:'example.com',company:'Example',allowPaid:true};
test('returns HR emails, status and the live source page for one credit',async()=>{const h=route();const r=await h.run(ask);const q=h.s.urls[0].searchParams;assert.equal(q.get('department'),'hr');assert.equal(q.get('limit'),'10');assert.equal(q.get('domain'),'example.com');assert.equal(r.people[0].email,'jane.smith@example.com');assert.equal(r.people[0].email_status,'valid');assert.equal(r.people[0].source_url,'https://example.com/team');assert.equal(r.creditsUsed,1);assert.equal(h.s.charges,1);assert.equal(h.s.released,0)});
test('searches by company name when the website is unknown',async()=>{const h=route();await h.run({company:'Example Foods',allowPaid:true});const q=h.s.urls[0].searchParams;assert.equal(q.get('company'),'Example Foods');assert.equal(q.get('domain'),null)});
test('no search runs without sign-in, consent, a company, plan credit or Hunter budget',async()=>{for(const [o,b,code] of [[{user:false},ask,401],[{},{...ask,allowPaid:undefined},400],[{},{allowPaid:true},400],[{used:5},ask,402],[{budget:'exhausted'},ask,503],[{budget:'unavailable'},ask,503]]){const h=route(o);assert.equal((await h.run(b)).status,code);assert.equal(h.s.urls.length,0);assert.equal(h.s.charges,0)}});
test('empty results, errors and timeouts release the Hunter credit and charge nothing',async()=>{for(const o of [{emails:[]},{status:500},{throws:true}]){const h=route(o);const r=await h.run(ask);assert.equal(r.people.length,0);assert.equal(h.s.released,1);assert.equal(h.s.charges,0)}});

function background({existingEmail=[]}={}){
 let listener;const requests=[];
 const ctx={importScripts(){},HIRELY_CONFIG:{SUPABASE_URL:'https://db.example',SUPABASE_ANON_KEY:'p',API_BASE:'https://app.example'},Date,URL,console:{log(){},warn(){}},chrome:{storage:{local:{get:async()=>({hirely_session:{access_token:'t',refresh_token:'r',expires_at:Date.now()+3600000,user:{id:'o'}}}),set:async()=>{},remove:async()=>{}}},runtime:{onMessage:{addListener:f=>listener=f},onInstalled:{addListener(){}}},tabs:{}},
 fetch:async(url,options={})=>{requests.push({url,options});if(url.includes('hunter-search'))return Response.json({people:[{email:'a@b.ca'}]});if(options.method==='POST')return Response.json([{id:1}]);return Response.json(url.includes('email=ilike')?existingEmail:[{id:99}])}};
 vm.createContext(ctx);vm.runInContext(fs.readFileSync('hirely-extension/background.js','utf8'),ctx);
 return{requests,run:m=>new Promise(r=>listener(m,{},r))};
}
const save={type:'HIRELY_SAVE_CONTACT',payload:{firstName:'Jane',lastName:'Smith',email:'jane@example.com',source:'company_search',url:''}};
test('extension needs consent before a company search',async()=>{const h=background();assert.equal((await h.run({type:'HIRELY_HUNTER_SEARCH',company:'X'})).ok,false);assert.equal(h.requests.length,0);assert.equal((await h.run({type:'HIRELY_HUNTER_SEARCH',company:'X',allowPaid:true})).people.length,1)});
test('a person without a LinkedIn URL is saved with the email',async()=>{const h=background();assert.equal((await h.run(save)).ok,true);const b=JSON.parse(h.requests.find(r=>r.options.method==='POST').options.body);assert.equal(b.email,'jane@example.com');assert.equal(b.linkedin_url,null);assert.equal(b.email_status,'unverified');assert.equal(b.email_source,'hunter_domain_search')});
test('an email that is already saved is not saved twice',async()=>{const h=background({existingEmail:[{id:3}]});assert.equal((await h.run(save)).error,'ALREADY_EXISTS');assert.equal(h.requests.some(r=>r.options.method==='POST'),false)});

function companyPanel(reply){
 const {document}=parseHTML('<html><body><h1>Example Foods</h1><div id="p" class="open"></div></body></html>');
 const h1=document.querySelector('h1');Object.defineProperty(h1,'innerText',{value:'Example Foods'});
 const panel=document.querySelector('#p'),sent=[];const code=fs.readFileSync('hirely-extension/content.js','utf8');
 const part=(a,b)=>code.slice(code.indexOf(a),code.indexOf(b,code.indexOf(a)));
 const loc={href:'https://www.linkedin.com/company/example-foods/'};
 const ctx={document,panel,location:loc,window:{location:loc},hirelyScrapeGen:0,canonicalUrl:v=>v,HIRELY_CONFIG:{API_BASE:'https://app'},closeHirely(){},render(){},setTimeout:f=>f(),escapeHtml:s=>String(s||'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';'),escapeAttr:s=>ctx.escapeHtml(s),titleCase:s=>s,sendMsg:async(m,t)=>{sent.push({m,t});return m.type==='HIRELY_ENRICH_COMPANY'?{info:null}:m.type==='HIRELY_HUNTER_SEARCH'?reply:{ok:true}}};
 vm.createContext(ctx);vm.runInContext(part('  async function renderCompany(session) {','  const PROFILE_RE=')+';globalThis.go=renderCompany',ctx);
 return{panel,sent,go:()=>ctx.go({})};
}
const tick=()=>new Promise(r=>setImmediate(r));
test('panel shows found HR contacts and saves one with its email',async()=>{const h=companyPanel({ok:true,people:[{first_name:'Jane',last_name:'<b>Smith',position:'HR Manager',email:'jane@example.com',email_status:'valid',source_url:'https://example.com/team'}]});await h.go();h.panel.querySelector('#hfdm').click();await tick();
 const req=h.sent.find(x=>x.m.type==='HIRELY_HUNTER_SEARCH');assert.equal(req.m.company,'Example Foods');assert.equal(req.m.allowPaid,true);assert.ok(req.t>=20000);
 assert.match(h.panel.innerHTML,/jane@example\.com/);assert.match(h.panel.innerHTML,/Mailbox verified/);assert.match(h.panel.innerHTML,/https:\/\/example\.com\/team/);assert.equal(h.panel.innerHTML.includes('<b>Smith'),false);
 h.panel.querySelector('[data-index]').click();await tick();const s=h.sent.find(x=>x.m.type==='HIRELY_SAVE_CONTACT').m.payload;assert.equal(s.email,'jane@example.com');assert.match(s.emailEvidence,/example\.com\/team/);assert.equal(h.panel.querySelector('[data-index]').textContent,'Saved')});
test('panel explains an empty search and lets the user try again',async()=>{const h=companyPanel({ok:true,people:[],message:'No HR contacts found. No credit used.'});await h.go();const b=h.panel.querySelector('#hfdm');b.click();await tick();assert.match(h.panel.textContent,/No HR contacts found/);assert.equal(!!b.disabled,false)});
test('company name falls back to the tab title, then to the slug with spaces',async()=>{
 const code=fs.readFileSync('hirely-extension/content.js','utf8');const a=code.indexOf('    const heading=Array.from'),b=code.indexOf('\n',code.indexOf('    const name=titleCase(heading',a));
 const run=(title,h1)=>{const ctx={document:{title,querySelectorAll:()=>h1.map(t=>({innerText:t}))},slug:'maple-lodge-farms',titleCase:s=>s.replace(/\b\w/g,c=>c.toUpperCase())};vm.createContext(ctx);vm.runInContext(code.slice(a,b)+';globalThis.out=name',ctx);return ctx.out};
 assert.equal(run('x',['','Maple Lodge Farms']),'Maple Lodge Farms');assert.equal(run('(3) Maple Lodge Farms: Home | LinkedIn',[]),'Maple Lodge Farms');assert.equal(run('LinkedIn',[]),'Maple Lodge Farms');assert.equal(run('',[]),'Maple Lodge Farms')});
