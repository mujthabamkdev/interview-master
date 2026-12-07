// Public revision labels only, never security/integrity hashes. Saved content
// snapshots additionally use SHA-256 to protect their exact persisted payload.
export function questionRevision(value:string):string {
  let hash=14695981039346656037n;
  for(const char of value){hash^=BigInt(char.codePointAt(0)!);hash=BigInt.asUintN(64,hash*1099511628211n);}
  return 'catalog-v1:'+hash.toString(16).padStart(16,'0');
}
