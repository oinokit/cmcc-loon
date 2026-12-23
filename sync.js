// Passive response-only parser. Never inspect request headers or credentials.
const KEY="cmcc.usage.snapshot.v1";
const STATUS="cmcc.usage.last.v1";
const CHECK="cmcc.usage.check.v3";
const DAY=86400000;
function number(x){
  return (typeof x==="number"||typeof x==="string")&&/^-?\d{1,10}(?:\.\d{1,8})?$/.test(String(x).trim())?Number(x):null;
}
const classes={E:"无正文",L:"超过大小上限",B:"非文本或二进制",H:"网页或 XML",J:"JSON 格式不完整",T:"其他文本",S:"无可用对象"};
function unwrap(s){
  // Strict, single-value, ordinary text envelopes. Never run callbacks or scan
  // arbitrary text for numbers. Ignore ambiguous forms and opaque payloads.
  if(s.startsWith("{")||s.startsWith("[")||s.startsWith('"'))return s;
  const form=/^(?:data|rspBody|result)=([^&]+)$/.exec(s);
  if(form)s=form[1].trim();
  if(/^%7b/i.test(s)&&/%7d$/i.test(s)){
    try{s=decodeURIComponent(form?s.replace(/\+/g," "):s).trim()}catch(_){return s}
  }
  s=s.replace(/^(?:while\s*\(\s*1\s*\)|for\s*\(\s*;\s*;\s*\))\s*;\s*/,"");
  const cb=/^(?:\/\*\*\/\s*)?[a-zA-Z_$][\w$]{0,99}(?:\.[a-zA-Z_$][\w$]{0,99}){0,3}\s*\(\s*(\{[\s\S]*\})\s*\)\s*;?$/.exec(s);
  return cb?cb[1]:s;
}
function inspect(body){
  if(body==null)return {kind:"E"};
  if(typeof body!=="string"){
    if(typeof ArrayBuffer!=="undefined"&&Object.prototype.toString.call(body)==="[object ArrayBuffer]")body=new Uint8Array(body);
    if(Object.prototype.toString.call(body)!=="[object Uint8Array]")return {kind:"B"};
    if(body.length>1500000)return {kind:"L"};
    try{
      if(typeof TextDecoder==="function")body=new TextDecoder("utf-8",{fatal:true}).decode(body);
      else{
        const chunks=[];
        for(let i=0;i<body.length;i+=4096){
          let s="";
          for(let j=i;j<Math.min(i+4096,body.length);j++)s+="%"+body[j].toString(16).padStart(2,"0");
          chunks.push(s);
        }
        body=decodeURIComponent(chunks.join(""));
      }
    }catch(_){return {kind:"B"}}
  }
  if(body.length>1500000)return {kind:"L"};
  let s=body.trim().replace(/^\)\]\}',?\s*/,"").trim();
  if(!s)return {kind:"E"};
  if(s[0]==="<")return {kind:"H"};
  if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/.test(s))return {kind:"B"};
  s=unwrap(s);
  try{
    let value=JSON.parse(s);
    if(typeof value==="string"&&value.trim().startsWith("{"))value=JSON.parse(value.trim());
    if(!value||typeof value!=="object"||Array.isArray(value))return {kind:"S"};
    return {value};
  }catch(_){return {kind:s[0]==="{"||s[0]==="["?"J":"T"}}
}
function extract(body){return parseRecord(inspect(body).value)}
function parseRecord(r){
  if(!r||typeof r!=="object"||Array.isArray(r))return null;
  if(r.retCode!=null&&!/^(000000|0)$/.test(String(r.retCode)))return null;
  if(r.success===false||r.success==="false"||r.code!=null&&!/^(0|0000|000000|200)$/.test(String(r.code)))return null;
  const payload=r.rspBody!==undefined?r.rspBody:r.data!==undefined?r.data:r;
  const b=typeof payload==="string"?inspect(payload).value:payload;
  if(!b||typeof b!=="object"||Array.isArray(b))return null;
  const arr=b.accoutQryInfoHis, book=Array.isArray(arr)&&arr.length===1?arr[0]:null;
  if(Array.isArray(arr)&&arr.length>1)return null;
  const plan=b.newPlanRemainQryRes||(b.planRemianFlowListRes||b.planRemainFlowListRes?b:null);
  const ids=[];
  for(const obj of [b,b.userInfo,b.userInformation,book,plan]){
    if(!obj)continue;
    for(const k of ["mobile","mobileNo","mobileNumber","phoneNum","phoneNo","msisdn","serviceNum","phoneNumber"]){
      const v=String(obj[k]||"").trim().replace(/^\+?86(?=1)/,"");
      if(/^1[3-9]\d(?:\d{4}|\*{4})\d{4}$/.test(v))ids.push(v.slice(0,3)+"****"+v.slice(-4));
    }
  }
  if(new Set(ids).size>1)return null;
  const x={};
  if(ids.length)x.id=ids[0];
  const balance=number(book&&book.allThisMonthBill);
  const fee=number(b.balance);
  if(balance!==null)x.balance=balance;
  else if(fee!==null)x.balance=fee;
  const list=plan&&(plan.planRemianFlowListRes||plan.planRemainFlowListRes);
  const flows=list&&(list.planRemianFlowRes||list.planRemainFlowRes);
  if(Array.isArray(flows)){
    for(const [type,key] of [["0","general"],["1","targeted"]]){
      const parts=flows.filter(f=>f&&String(f.flowtype)===type);
      if(parts.length!==1)continue;
      const f=parts[0],unit=String(f.unit).toUpperCase();
      const scale=["04","GB"].includes(unit)?1:["03","MB"].includes(unit)?1/1024:0;
      const remain=number(f.flowRemainNum),used=number(f.flowUsdNum);
      if(!scale||remain===null||remain<0)continue;
      x[key]={remain:remain*scale,used:used!==null&&used>=0?used*scale:null};
    }
  }
  return Object.keys(x).length?x:null;
}
function update(old,x,t){
  // Combine only records carrying the same masked identifier.
  const next=x.id&&old&&old.id===x.id?{id:x.id}:{};
  if(x.id)next.id=x.id;
  for(const key of ["balance","general","targeted"]){
    if(x[key]!==undefined)next[key]={at:t,value:x[key]};
    else if(next.id&&old&&next.id===old.id&&old[key]&&old[key].at<=t&&t-old[key].at<DAY)next[key]=old[key];
  }
  next.at=t;
  return next;
}
function format(s,t){
  const valid=v=>v&&Number.isFinite(v.at)&&v.at<=t&&t-v.at<DAY;
  const title="中国移动"+(valid(s)&&s.id&&/^1\d\d\*{4}\d{4}$/.test(s.id)?" · 尾号"+s.id.slice(-4):"");
  const rows=[];
  for(const [key,name] of [["balance","余额"],["general","通用"],["targeted","定向"]]){
    const item=s&&s[key];if(!valid(item))continue;
    const d=new Date(item.at);
    const ts=[d.getMonth()+1,d.getDate(),d.getHours(),d.getMinutes()].map(n=>String(n).padStart(2,"0"));
    const time=ts[0]+"/"+ts[1]+" "+ts[2]+":"+ts[3];
    const v=item.value;
    if(key==="balance"&&Number.isFinite(v))rows.push(time+" 余额 "+v.toFixed(2)+" 元"+(v<20?"（偏低）":""));
    if(key!=="balance"&&v&&Number.isFinite(v.remain))rows.push(time+" "+name+"剩 "+v.remain.toFixed(2)+" GB"+(Number.isFinite(v.used)?"，已用 "+v.used.toFixed(2)+" GB":"")+(key==="general"&&v.remain<5?"（偏低）":""));
  }
  return [title,rows.length?(s.id?"App 最近记录 · 非实时":"单次记录 · 未识别号码"):"暂无可用余量",rows.join("\n")||"近 24 小时未同步到可读余量。请以中国移动 App 为准。"];
}
function diagnose(store,now,post){
  let d;
  try{d=JSON.parse(store.read(CHECK)||"null")}catch(_){}
  const fresh=t=>Number.isFinite(t)&&t<=now&&now-t<300000;
  const say=(code,msg)=>post("移动同步自检 v3",code,msg);
  if(!d||!fresh(d.seen))return say("M0","最近 5 分钟没有匹配到页面响应。");
  if(fresh(d.failed))return say("M4","未能写入本机记录，请检查存储权限。");
  const fields=["id","balance","general","targeted"].map((k,i)=>fresh(d[k])?["号码","余额","通用","定向"][i]:"").filter(Boolean);
  if(!fields.length){
    const kinds=Object.keys(classes).filter(k=>fresh(d[k]));
    const desc=kinds.map(k=>classes[k]).join("、");
    if(fresh(d.json))return say("M2","JSON 未识别到套餐字段。"+(desc?"另有 "+desc:""));
    return say("M1-"+(kinds.join("+")||"U"),desc||"正文类型未知");
  }
  const complete=fresh(d.combined);
  return say(complete?"M5":"M3", "最近 5 分钟识别到："+fields.join("、")+(complete?"。已同号汇总，请核对数值。":"。未形成完整的同号记录。"));
}
function run(store,body,now,post,action){
  if(body===undefined&&action==="clear"){
    for(const key of [KEY,STATUS,CHECK,"cmcc.usage.check.v1","cmcc.usage.check.v2"])store.write(undefined,key);
    const remains=[KEY,STATUS,CHECK].some(k=>store.read(k));
    post("移动同步",remains?"清除未完成":"已清除本机记录","仅处理本插件记录");return;
  }
  if(body===undefined&&action==="check"){diagnose(store,now,post);return}
  let old=null;
  try{old=JSON.parse(store.read(KEY)||"null")}catch(_){}
  if(body===undefined){
    if(old&&(!Number.isFinite(old.at)||now-old.at>=DAY||old.at>now)){store.write(undefined,KEY);old=null}
    const msg=format(old,now);
    if(!old||!(old.balance||old.general||old.targeted)){
      const last=Number(store.read(STATUS));
      if(!last||now-last>=DAY||now<last){
        msg[2]="近 24 小时没有匹配到指定页面响应。";
        if(last)store.write(undefined,STATUS);
      }else msg[2]=old&&old.id?"仅识别到脱敏号码，未读到余量。":"匹配到页面响应，但未识别出可读的余额或流量。";
    }
    if(now-Number(store.read(STATUS)||0)>=DAY)store.write(undefined,CHECK);
    post(...msg);return;
  }
  store.write(String(now),STATUS);
  let d={};
  try{const prev=JSON.parse(store.read(CHECK)||"null");
    if(prev&&prev.seen<=now&&now-prev.seen<300000){
      for(const k of ["id","balance","general","targeted","json","failed",...Object.keys(classes)]){
        if(Number.isFinite(prev[k]))d[k]=prev[k];
      }
    }
  }catch(_){}
  d.seen=now;
  const parsed=inspect(body);
  const x=parseRecord(parsed.value);
  if(!x){
    if(parsed.value)d.json=now;
    else d[parsed.kind]=now;
    if(old&&old.id&&["balance","general","targeted"].every(k=>old[k]&&old[k].at<=now&&now-old[k].at<300000))
      d.combined=Math.min(old.balance.at,old.general.at,old.targeted.at);
    store.write(JSON.stringify(d),CHECK);return;
  }
  for(const k of Object.keys(x)) d[k]=now;
  // Never attach unlabelled amounts to a previously seen phone number.
  const next=update(old,x,now);
  if(!store.write(JSON.stringify(next),KEY)){
    d.failed=now;store.write(JSON.stringify(d),CHECK);
    post("移动同步","M4","无法保存记录，请检查存储权限。");return;
  }
  delete d.failed;
  if(next.id&&next.balance&&next.general&&next.targeted)
    d.combined=Math.min(next.balance.at,next.general.at,next.targeted.at);
  store.write(JSON.stringify(d),CHECK);
  if(!old||old.id!==next.id||!old.balance&&next.balance||!old.general&&next.general||!old.targeted&&next.targeted){
    if(action!=="quiet"&&(next.balance||next.general||next.targeted))post(...format(next,now));
  }
}
if(typeof $done==="function"){
 const response=typeof $response!=="undefined"&&$response;
 const action=typeof $argument==="string"?$argument:typeof $argument==="object"&&$argument&&$argument.testing===true?"quiet":"";
 try{run($persistentStore,response?($response.body||""):undefined,Date.now(),(...args)=>$notification.post(...args),action)}
 finally{if(response)$done({});else $done()}
}else if(typeof module!=="undefined")module.exports={extract,update,format,run};
