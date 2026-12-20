// Standalone private project. Set ATCORA_SECRET and ATCORA_ANON_KEY in Script
// Properties, then run installWeeklyMaster once. No public web deployment.
function installWeeklyMaster() {
  syncWeeklyMaster();
  const old = ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'syncWeeklyMaster');
  ScriptApp.newTrigger('syncWeeklyMaster').timeBased().inTimezone('Asia/Kolkata')
    .onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(8).nearMinute(40).create();
  old.forEach(t => ScriptApp.deleteTrigger(t));
}

function syncWeeklyMaster() {
  const props = PropertiesService.getScriptProperties();
  const secret = props.getProperty('ATCORA_SECRET');
  const key = props.getProperty('ATCORA_ANON_KEY');
  if (!secret || !key) throw Error('Configure the two private script properties first');
  const book = SpreadsheetApp.openById('1DIpl9RHw6zdKsJDoanxZCKH_72Ohzl4flGsD4spmO9U');
  const records = collectMaster(book);
  const response = UrlFetchApp.fetch('https://ilkrqlxrqaelflslbdnx.supabase.co/rest/v1/rpc/sync_weekly_master', {
    method:'post', contentType:'application/json', headers:{apikey:key},
    payload:JSON.stringify({secret,records}), followRedirects:false, muteHttpExceptions:true
  });
  if (response.getResponseCode() !== 200) throw Error('Master sync failed with HTTP ' + response.getResponseCode());
  console.log(response.getContentText());
}

function collectMaster(book) {
  const units = ['ADC','APP','ACC','ACC(S)','OCC','PLR'];
  const validity = ['ADC','APP+APP(S)','ACC','ACC+ACC(S)','OCC','PLR'];
  function table(name, header, width, checks) {
    const sheet = book.getSheetByName(name);
    const rows = sheet.getRange(header,1,sheet.getLastRow()-header+1,width).getDisplayValues();
    const labels = rows.shift().map(l => l.trim().toUpperCase());
    for (const [col,v] of Object.entries(checks)) if (labels[col] !== v) throw Error('Check columns in '+name);
    const map = new Map();
    for (const row of rows) {
      const id = row[name === 'ATCO LIST' ? 1 : 0].trim();
      if (!id) continue;
      if (!/^\d+$/.test(id) || map.has(id)) throw Error('Check IDs in '+name);
      map.set(id,row);
    }
    return map;
  }
  const master = table('ATCO LIST',1,12,{1:'EMPLOYEE NO',8:'DOB',9:'DOJ_AAI',10:'DOJ',11:'DOS'});
  const ratings = table('MASTER DATA',2,10,{...units.reduce((o,u,i)=>{o[4+i]=u;return o;},{})});
  const checks = {0:'EMP ID'};
  validity.forEach((u,i)=>{checks[38+i]=u;checks[44+i]=u;});
  const training = table('TRAINING DATA',2,50,checks);
  const groups = book.getSheetByName('TRAINING DATA').getRange(1,39,1,12).getDisplayValues()[0];
  if (groups[0].trim()!=='INSTRUCTOR VALIDITY' || groups[6].trim()!=='EXAMINER VALIDITY') throw Error('Check validity headers');
  const tabs = units.map(u=>table(u,2,5,{0:'EMP ID',4:'RATING STATUS'}));
  const records = buildMasterRows(master,training,ratings,tabs,units,validity);
  if (!records.length || !ratings.size || !training.size || !records.some(r=>r.dob)) throw Error('Incomplete master');
  return records;
}

function buildMasterRows(master,training,ratings,tabs,units,validity) {
  function iso(value) {
    if (!value) return undefined;
    const m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(value.trim());
    if (!m) throw Error('Unexpected source date format');
    const s = m[3]+'-'+m[2].padStart(2,'0')+'-'+m[1].padStart(2,'0');
    if (new Date(s).toISOString().slice(0,10)!==s) throw Error('Invalid calendar date');
    return s;
  }
  return Array.from(master,([id,row])=>{
    const out = {id,dob:iso(row[8]),aai:iso(row[9]),dos:iso(row[11]),statuses:{}};
    const r = ratings.get(id);
    if (r) units.forEach((u,i)=>{
      const tab = tabs[i].get(id);
      const value = r[i+4];
      if (tab && tab[4]===value && (value==='1'||value==='0')) out.statuses[u]=value;
    });
    const t = training.get(id);
    if (t) {
      out.instructor={}; out.examiner={};
      validity.forEach((u,i)=>{
        if(t[38+i]) out.instructor[u]=iso(t[38+i]);
        if(t[44+i]) out.examiner[u]=iso(t[44+i]);
      });
    }
    return out;
  });
}
