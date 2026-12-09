/* Sauce Boss online leaderboard.
   - Settings come from leaderboard-data.json; scores/accounts live in a Google Sheet via the Apps Script in Code.gs.
   - All tabs are fetched in ONE request while the loading screen plays, then cached, so switching tabs is instant.
   - Anything that fails gets an error code (shown to the player) and is reported to the "Errors" tab of the sheet.
   Error codes:
     CFG-101  leaderboard-data.json could not be loaded
     LB-101   scores request failed (network / HTTP)
     LB-102   scores reply not understood (old Code.gs deployed?)
     AUTH-101 / AUTH-102   sign-in server unreachable / unexpected reply
     SUB-101 / SUB-102 / SUB-103   posting a score: unreachable / unexpected reply / server refused
     MUS-201  music could not load from any source (reported by the game)
   Exposes window.SauceLB. No dependencies. */
(function(){
'use strict';

var DEFAULTS={
  backend:{type:'google-sheets',url:''},
  limit:20,nameMaxLength:12,
  boards:[
    {id:'normal',label:'Normal',mode:'normal',sortBy:'score',unit:'pts'},
    {id:'infinite',label:'Infinite',mode:'infinite',sortBy:'score',unit:'pts'},
    {id:'dips',label:'Dips',mode:null,sortBy:'dips',unit:'dips'},
    {id:'cash',label:'Money',mode:null,sortBy:'cash',unit:'$'}
  ],
  entries:[]
};
var NAME_KEY='sauceboss-lbname',TOKEN_KEY='sauceboss-lbtoken',SKIP_KEY='sauceboss-lbskip';
var FRESH_MS=60000; /* cached boards younger than this are shown without asking the server again */
var cfg=DEFAULTS,ready=null,cfgErr='',lastErr='',cache={},allP=null;

function settle(){try{if(window.sbSettle)window.sbSettle('lb');}catch(e){}}

function load(){
  if(ready)return ready;
  ready=fetch('leaderboard-data.json',{cache:'no-store'})
    .then(function(r){if(!r.ok)throw new Error('http '+r.status);return r.json();})
    .then(function(j){cfg=Object.assign({},DEFAULTS,j,{backend:Object.assign({},DEFAULTS.backend,j.backend||{})});})
    .catch(function(e){cfg=DEFAULTS;cfgErr='CFG-101';report('CFG-101',String(e&&e.message||e));})
    .then(function(){
      if(online())fetchAll().then(settle);else settle(); /* start loading every tab right away */
    });
  return ready;
}

function online(){return !!(cfg.backend&&cfg.backend.url);}

function store(k,v){try{if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v);}catch(e){}}
function read(k){try{return localStorage.getItem(k)||'';}catch(e){return '';}}
function getName(){return read(NAME_KEY);}
function loggedIn(){return !!(read(NAME_KEY)&&read(TOKEN_KEY));}
function logout(){store(NAME_KEY,null);store(TOKEN_KEY,null);}
function skipped(){return read(SKIP_KEY)==='1';}
function setSkipped(v){store(SKIP_KEY,v?'1':null);}

/* POST JSON as text/plain so the browser skips the CORS preflight that Apps Script can't answer.
   Never rejects: resolves the parsed reply, or {ok:false,reason:'net'|'bad-reply',raw}. */
function call(body){
  return fetch(cfg.backend.url,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify(body)})
    .then(function(r){return r.text();})
    .then(function(t){try{return JSON.parse(t);}catch(e){return {ok:false,reason:'bad-reply',raw:String(t).slice(0,80)};}},
          function(err){return {ok:false,reason:'net',raw:String(err&&err.message||err)};});
}

/* ---- error reporting: shown to the player and logged to the sheet (max 8 per visit, no repeats) ---- */
var reported={},reportCount=0;
function report(code,detail){
  var key=code+'|'+detail;
  if(reported[key]||reportCount>=8)return;
  reported[key]=1;reportCount++;
  try{
    if(!online())return; /* nowhere to send it (e.g. CFG-101 before settings are known) */
    call({action:'log',code:code,detail:String(detail||'').slice(0,300),name:getName(),
          page:String(location.pathname||'').slice(0,100),ua:String(navigator.userAgent||'').slice(0,200)});
  }catch(e){}
}

/* Turns a failed reply into a player-friendly message that includes the error code, and reports it. */
function explain(j,prefix){
  j=j||{};
  if(j.reason==='net'){report(prefix+'-101',j.raw);return 'Could not reach the server (error '+prefix+'-101). Check your connection.';}
  if(j.reason==='bad-reply'||j.reason==='bad request'){report(prefix+'-102',j.raw||j.reason);return 'The server sent an unexpected reply (error '+prefix+'-102).';}
  if(prefix==='SUB'&&(j.reason==='full'||j.reason==='server error')){report('SUB-103',j.reason);return 'The server could not save your score (error SUB-103).';}
  return j.reason||'Something went wrong.';
}

/* action: 'register' or 'login'. Resolves {ok:true,name} or {ok:false,reason}. */
function auth(action,name,password){
  return load().then(function(){
    if(!online())return {ok:false,reason:'Online leaderboard is not set up yet.'};
    name=String(name||'').replace(/\s+/g,' ').trim();
    if(!name)return {ok:false,reason:'Enter a username.'};
    if(!password)return {ok:false,reason:'Enter a password.'};
    return call({action:action==='register'?'register':'login',name:name,password:password}).then(function(j){
      if(j&&j.ok&&j.token){store(NAME_KEY,j.name);store(TOKEN_KEY,j.token);setSkipped(false);return {ok:true,name:j.name};}
      return {ok:false,reason:explain(j,'AUTH')};
    });
  });
}

function boardById(id){
  for(var i=0;i<cfg.boards.length;i++)if(cfg.boards[i].id===id)return cfg.boards[i];
  return cfg.boards[0];
}

/* One request for every tab. Resolves true if the cache was refreshed. */
function fetchAll(){
  if(allP)return allP;
  allP=load().then(function(){
    if(!online())return false;
    var spec=cfg.boards.map(function(b){return b.id+','+b.sortBy+','+(b.mode||'');}).join(';');
    var url=cfg.backend.url+(cfg.backend.url.indexOf('?')<0?'?':'&')+'all=1&spec='+encodeURIComponent(spec)+
            '&limit='+cfg.limit+'&t='+Date.now();
    return fetch(url)
      .then(function(r){if(!r.ok)throw {code:'LB-101',detail:'http '+r.status};return r.text();},
            function(err){throw {code:'LB-101',detail:String(err&&err.message||err)};})
      .then(function(t){
        var j;try{j=JSON.parse(t);}catch(e){throw {code:'LB-102',detail:'not json: '+String(t).slice(0,80)};}
        if(!j||!j.ok||!j.boards||typeof j.boards!=='object')throw {code:'LB-102',detail:'unexpected shape (old Code.gs?)'};
        var now=Date.now();
        Object.keys(j.boards).forEach(function(id){
          if(Array.isArray(j.boards[id]))cache[id]={res:{rows:j.boards[id],source:'online'},t:now};
        });
        lastErr='';return true;
      })
      .catch(function(e){
        lastErr=(e&&e.code)||'LB-101';
        report(lastErr,(e&&e.detail)||String(e));
        return false;
      });
  }).then(function(v){allP=null;return v;});
  return allP;
}

function offline(id,err){
  var b=boardById(id);
  var rows=(cfg.entries||[]).filter(function(e){return !b.mode||e.mode===b.mode;})
    .sort(function(a,c){return (c[b.sortBy]||0)-(a[b.sortBy]||0);}).slice(0,cfg.limit);
  return {rows:rows,source:'offline',error:err||''};
}

/* Instant read of whatever is cached: {res,fresh} or null. Never touches the network. */
function cached(id){
  var c=cache[id];
  return c?{res:c.res,fresh:Date.now()-c.t<FRESH_MS}:null;
}

/* Resolves {rows,source:'online'|'offline',error?}. Uses the cache when fresh; force=true always asks the server. */
function fetchBoard(id,force){
  return load().then(function(){
    if(!online())return offline(id,cfgErr);
    var c=cache[id];
    if(c&&!force&&Date.now()-c.t<FRESH_MS)return c.res;
    return fetchAll().then(function(){
      var c2=cache[id];
      if(c2)return c2.res;
      return offline(id,lastErr||'LB-101');
    });
  });
}

/* Mark every cached board stale (after posting a score) but keep showing it until the refresh arrives. */
function invalidate(){Object.keys(cache).forEach(function(k){cache[k].t=0;});}

/* run = {mode,score,dips,cash,level}. Needs a signed-in account.
   Resolves {ok:true} or {ok:false,reason,needLogin?}. */
function submit(run){
  return load().then(function(){
    if(!online())return {ok:false,reason:'Online leaderboard is not set up yet.'};
    if(!loggedIn())return {ok:false,reason:'Sign in to post your score.',needLogin:true};
    return call({
      action:'submit',name:getName(),token:read(TOKEN_KEY),
      mode:run.mode==='infinite'?'infinite':'normal',
      score:Math.max(0,Math.floor(run.score||0)),
      dips:Math.max(0,Math.floor(run.dips||0)),
      cash:Math.max(0,Math.floor(run.cash||0)),
      level:Math.max(1,Math.floor(run.level||1))
    }).then(function(j){
      if(j&&j.ok){invalidate();return {ok:true};}
      if(j&&j.reason==='auth'){logout();return {ok:false,reason:'Please sign in again.',needLogin:true};}
      return {ok:false,reason:explain(j,'SUB')};
    });
  });
}

/* Renders rows into a container using textContent only (names are untrusted). */
function render(container,result,boardId){
  var b=boardById(boardId);
  container.textContent='';
  if(!result.rows.length){
    var p=document.createElement('p');p.className='lede';p.textContent='No scores yet. Be the first!';container.appendChild(p);return;
  }
  var me=getName().toLowerCase();
  result.rows.forEach(function(r,i){
    var li=document.createElement('div');li.className='lb-row'+(me&&String(r.name).toLowerCase()===me?' me':'');
    var rank=document.createElement('span');rank.className='lb-rank';rank.textContent=String(i+1);
    var nm=document.createElement('span');nm.className='lb-name';nm.textContent=String(r.name);
    var v=document.createElement('b');v.className='lb-val';
    var val=r[b.sortBy]||0;v.textContent=(b.unit==='$'?'$'+val:val);
    li.appendChild(rank);li.appendChild(nm);li.appendChild(v);container.appendChild(li);
  });
}

window.SauceLB={load:load,isOnline:online,fetchBoard:fetchBoard,cached:cached,prefetch:fetchAll,invalidate:invalidate,
  submit:submit,render:render,report:report,auth:auth,logout:logout,loggedIn:loggedIn,getName:getName,
  skipped:skipped,setSkipped:setSkipped,boards:function(){return cfg.boards;}};
load();
})();
