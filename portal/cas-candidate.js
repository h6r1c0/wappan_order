// D1-compatible conditional statement model, exercised with local SQLite.
// Snapshot storage is a bounded simulation, not production schema.
// D1 adapter must read primary/session-consistent state and check meta.changes.
export const CAS_SCHEMA='CREATE TABLE IF NOT EXISTS isolated_portal (scope TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)))';
export const CAS_READ='SELECT revision,body FROM isolated_portal WHERE scope=?';
export const CAS_UPDATE='UPDATE isolated_portal SET body=?,revision=revision+1 WHERE scope=? AND revision=?';
export async function mutateCAS(store,scope,transition,{attempts=3}={}){
 for(let i=0;i<attempts;i++){
  const row=await store.read(scope);if(!row)throw Error('受付状態を確認できません');
  const value=JSON.parse(row.body),result=await transition(value);
  const body=JSON.stringify(value);
  if(body===row.body){ // Replay/read paths still need current revision.
   if(await store.matches(scope,row.revision))return result;
  }else if(await store.compareWrite(scope,row.revision,body))return result;
 }
 throw Error('受付状態が更新されました。再確認してください');
}
