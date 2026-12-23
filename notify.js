function message(a, now) {
  const title = "中国移动 · 手动记录" + (/^\d{4}$/.test(a.suffix) ? " 尾号" + a.suffix : "");
  const reminder = [title,"请打开中国移动查看余额和流量","查看后可在插件参数中更新记录和时间。"];
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)$/.exec(a.stamp);
  if (!m) return reminder;
  const d = new Date(+m[1],+m[2]-1,+m[3],+m[4],+m[5]);
  const fields = [d.getFullYear(),d.getMonth()+1,d.getDate(),d.getHours(),d.getMinutes()];
  if (fields.some((v,i)=>v!==+m[i+1]) || now<d) return reminder;
  if (now-d>=86400000) return [title,"记录已满 24 小时，请重新查询","上次记录 "+a.stamp];
  const lines = [];
  if (/^-?\d{1,6}(\.\d{1,4})?$/.test(a.fee)) lines.push("余额 "+a.fee+" 元"+(+a.fee<20?"（低于 20 元）":""));
  if (/^\d{1,6}(\.\d{1,4})?$/.test(a.flow)) lines.push("通用流量 "+a.flow+" GB"+(+a.flow<5?"（低于 5 GB）":""));
  return lines.length ? [title,"记录于 "+a.stamp+" · 非实时",lines.join("\n")] : reminder;
}
if (typeof $done === "function") {
  try { $notification.post(...message($argument || {},new Date())); }
  finally { $done(); }
} else if (typeof module !== "undefined") module.exports=message;
