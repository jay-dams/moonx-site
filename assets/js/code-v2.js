(function(){"use strict";
var K="moonx.code",S="moonx.seen",D=2592e6,APP="https://lfg.moonx.fi",now=Date.now();
function clean(v){v=String(v||"").trim().toLowerCase();return/^[a-z0-9_-]{1,32}$/.test(v)?v:""}
function fresh(o){return o&&clean(o.v)&&now-o.at<D?o:null}
function read(){var o={};try{o=JSON.parse(localStorage.getItem(K)||"{}")||{}}catch(e){}
var r={f:fresh(o.f),l:fresh(o.l)};
if(!r.f&&!r.l){var old="";try{old=clean(localStorage.getItem("moonx.c"))}catch(e){}if(old)r={f:{v:old,at:now},l:{v:old,at:now}}}
return r}
function inside(){try{return/^(www\.)?moonx\.fi$/.test(new URL(document.referrer).hostname)}catch(e){return false}}
function once(k){if(no())return false;try{var l=JSON.parse(sessionStorage.getItem(S)||"[]");if(l.indexOf(k)>=0)return false;l.push(k);sessionStorage.setItem(S,JSON.stringify(l));return true}catch(e){return true}}
function count(){try{return JSON.parse(sessionStorage.getItem(S)||"[]").length}catch(e){return 0}}
function no(){try{return localStorage.getItem("moonx.consent")==="denied"}catch(e){return false}}
function wipe(){try{localStorage.removeItem(K);localStorage.removeItem("moonx.c");sessionStorage.removeItem(S)}catch(e){}}
function hit(ev,c){if(navigator.webdriver||no())return;var b=JSON.stringify({e:ev,c:c});
try{if(navigator.sendBeacon&&navigator.sendBeacon("/api/hit",b))return}catch(e){}
try{fetch("/api/hit",{method:"POST",body:b,keepalive:true}).catch(function(){})}catch(e){}}
if(no())wipe();
var st=read(),c="";
try{c=clean(new URLSearchParams(location.search).get("c"))}catch(e){}
if(inside()&&st.l)c="";
if(c){if(!st.f)st.f={v:c,at:now};st.l={v:c,at:now}}
if(st.l&&!no()){try{localStorage.setItem(K,JSON.stringify(st));localStorage.removeItem("moonx.c")}catch(e){}}
if(c){if(once("v:"+c))hit("visit",c)}else if(!count()&&once("v:none"))hit("visit","none");
window.addEventListener("moonx:consent",function(e){if(e.detail==="denied")wipe()});
function tag(a){if(!st.l)return;try{var u=new URL(a.href);u.searchParams.set("c",st.l.v);u.searchParams.set("c_first",(st.f||st.l).v);if(a.href!==u.toString())a.href=u.toString()}catch(e){}}
function all(){document.querySelectorAll('a[href^="'+APP+'"]').forEach(tag)}
function go(e){var a=e.target&&e.target.closest&&e.target.closest('a[href^="'+APP+'"]');if(!a||e.type==="auxclick"&&e.button!==1)return;tag(a);
var ev=/\/sign_up/.test(a.href)?"signup_click":"login_click";if(once(ev))hit(ev,st.l?st.l.v:"none")}
document.addEventListener("click",go,true);document.addEventListener("auxclick",go,true);
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",all);else all();
})();
