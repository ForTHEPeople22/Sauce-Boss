/* Sauce Boss online leaderboard.
   Loads settings from leaderboard-data.json, talks to a Google Apps Script web app (Code.gs) backed by a Google Sheet,
   and falls back to the entries in that JSON file when offline or not configured.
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
var cfg=DEFAULTS,ready=null;

function load(){
  if(ready)return ready;
  ready=fetch('leaderboard-data.json',{cache:'no-store'})
    .then(function(r){if(!r.ok)throw new Error('http '+r.status);return r.json();})
    .then(function(j){cfg=Object.assign({},DEFAULTS,j,{backend:Object.assign({},DEFAULTS.backend,j.backend||{})});})
    .catch(function(){cfg=DEFAULTS;}); /* e.g. opened from file:// */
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

/* POST JSON as text/plain so the browser skips the CORS preflight that Apps Script can't answer */
function call(body){
  return fetch(cfg.backend.url,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify(body)})
    .then(function(r){
      return r.text().then(function(t){
        try{return JSON.parse(t);}catch(e){return {ok:false,reason:'bad-reply'};}
      });
    });
}
var NET_FAIL={ok:false,reason:'Could not reach the server. Check the Web app URL and that access is set to Anyone.'};
var BAD_REPLY='The server sent an unexpected reply. In Apps Script, redeploy: Deploy > Manage deployments > Edit > New version.';
function explain(j){
  if(!j)return NET_FAIL.reason;
  if(j.reason==='bad-reply'||j.reason==='bad request')return BAD_REPLY;
  return j.reason||'Something went wrong.';
}

/* action: 'register' or 'login'. Resolves {ok:true,name} or {ok:false,reason}. */
function auth(action,name,password){
  return load().then(function(){
    if(!online())return {ok:false,reason:'Online leaderboard is not set up yet.'};
    name=String(name||'').replace(/\s+/g,' ').trim();
    if(!name)return {ok:false,reason:'Enter a username.'};
    if(!password)return {ok:false,reason:'Enter a password.'};
    return call({action:action==='register'?'register':'login',name:name,password:password})
      .then(function(j){
        if(j&&j.ok&&j.token){store(NAME_KEY,j.name);store(TOKEN_KEY,j.token);setSkipped(false);return {ok:true,name:j.name};}
        return {ok:false,reason:explain(j)};
      })
      .catch(function(){return NET_FAIL;});
  });
}

function boardById(id){
  for(var i=0;i<cfg.boards.length;i++)if(cfg.boards[i].id===id)return cfg.boards[i];
  return cfg.boards[0];
}

/* Returns {rows:[{name,score,dips,cash,level,mode}], source:'online'|'offline'} */
function fetchBoard(id){
  return load().then(function(){
    var b=boardById(id);
    function offline(){
      var rows=(cfg.entries||[]).filter(function(e){return !b.mode||e.mode===b.mode;})
        .sort(function(a,c){return (c[b.sortBy]||0)-(a[b.sortBy]||0);}).slice(0,cfg.limit);
      return {rows:rows,source:'offline'};
    }
    if(!online())return offline();
    var q=(cfg.backend.url.indexOf('?')<0?'?':'&')+'sortBy='+b.sortBy+(b.mode?'&mode='+b.mode:'')+
          '&limit='+cfg.limit+'&t='+Date.now();
    return fetch(cfg.backend.url+q)
      .then(function(r){if(!r.ok)throw new Error('http '+r.status);return r.json();})
      .then(function(j){if(!j||!j.ok||!Array.isArray(j.rows))throw new Error('bad reply');return {rows:j.rows,source:'online'};})
      .catch(offline);
  });
}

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
      if(j&&j.ok)return {ok:true};
      if(j&&j.reason==='auth'){logout();return {ok:false,reason:'Please sign in again.',needLogin:true};}
      return {ok:false,reason:'Could not post score: '+explain(j)};
    }).catch(function(){return NET_FAIL;});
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

window.SauceLB={load:load,isOnline:online,fetchBoard:fetchBoard,submit:submit,render:render,
  auth:auth,logout:logout,loggedIn:loggedIn,getName:getName,skipped:skipped,setSkipped:setSkipped,
  boards:function(){return cfg.boards;}};
load();
})();
