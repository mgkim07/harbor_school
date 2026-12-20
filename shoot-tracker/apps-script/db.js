// Supabase REST 호출(service role). Script Properties의 SUPABASE_URL, SUPABASE_SERVICE_KEY를 쓴다.
function dbCall(method, path, body, prefer) {
  const p = PropertiesService.getScriptProperties();
  const key = p.getProperty('SUPABASE_SERVICE_KEY');
  const headers = { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
  if (prefer) headers.Prefer = prefer;
  const opts = { method, headers, muteHttpExceptions: true };
  if (body !== undefined) opts.payload = JSON.stringify(body);
  const resp = UrlFetchApp.fetch(p.getProperty('SUPABASE_URL') + '/rest/v1/' + path, opts);
  const code = resp.getResponseCode();
  const text = resp.getContentText();
  if (code < 200 || code >= 300) throw new Error('Supabase ' + method + ' ' + path + ' -> ' + code + ': ' + text);
  return text ? JSON.parse(text) : null;
}

function dbSelect(table, query) {
  return dbCall('get', table + (query ? '?' + query : ''));
}

function dbUpsert(table, rows, onConflict) {
  return dbCall('post', table + '?on_conflict=' + onConflict, rows, 'resolution=merge-duplicates,return=representation');
}

// 이미 있는 행(유니크 위반)은 조용히 건너뛴다.
function dbInsertIgnore(table, rows) {
  return dbCall('post', table, rows, 'resolution=ignore-duplicates,return=representation');
}

function dbRpc(name, args) {
  return dbCall('post', 'rpc/' + name, args);
}

if (typeof module !== 'undefined') module.exports = { dbSelect, dbUpsert, dbInsertIgnore, dbRpc };
