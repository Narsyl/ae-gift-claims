import {DatabaseSync} from 'node:sqlite'
import {createHash,createHmac,randomBytes} from 'node:crypto'
const digest=t=>createHash('sha256').update(t).digest('hex')
export function ledger(path){
 const db=new DatabaseSync(path)
 db.exec(`PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS claims(
 token TEXT PRIMARY KEY, customer TEXT UNIQUE, email TEXT UNIQUE,
 state TEXT DEFAULT 'ready', card TEXT UNIQUE, updated TEXT DEFAULT CURRENT_TIMESTAMP)`)
 const find=t=>db.prepare('SELECT * FROM claims WHERE token=?').get(digest(t))
 db.exec('CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
 // One secret per ledger, created on first use and kept only on the volume. A customer's link is
 // derived from it, so links can be recreated for the email platform without storing them.
 function linkToken(customer){
  db.prepare("INSERT OR IGNORE INTO meta(key,value) VALUES('link_secret',?)").run(randomBytes(32).toString('hex'))
  const {value}=db.prepare("SELECT value FROM meta WHERE key='link_secret'").get()
  return createHmac('sha256',Buffer.from(value,'hex')).update(customer).digest('hex')
 }
 const count=()=>Number(db.prepare('SELECT COUNT(*) AS n FROM claims').get().n)
 // Add many customers at once. Existing customers and emails are left untouched. Refuses to pass the cap.
 function inviteMembers(members,max){
  const valid=[],seen=new Set()
  let skipped=0
  for(let {id,email} of members){
   email=String(email||'').trim().toLowerCase()
   if(typeof id!=='string'||!/^\d+$/.test(id)||!/^[a-z0-9][a-z0-9._+%-]*@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)||seen.has(id)||seen.has(email)){skipped++;continue}
   seen.add(id);seen.add(email)
   valid.push({customer:'gid://shopify/Customer/'+id,email})
  }
  if(!Number.isInteger(max)||max<1||count()+valid.length>max)throw Error('Invitation cap exceeded')
  let added=0
  db.exec('BEGIN IMMEDIATE')
  try{
   for(const {customer,email} of valid)added+=Number(db.prepare('INSERT OR IGNORE INTO claims(token,customer,email) VALUES(?,?,?)').run(digest(linkToken(customer)),customer,email).changes)
   db.exec('COMMIT')
  }catch(e){db.exec('ROLLBACK');throw e}
  return {added,existing:valid.length-added,skipped,total:count()}
 }
 function invite(entries){
  db.exec('BEGIN IMMEDIATE')
  try{
   const rows=entries.map(({id,email})=>{
    email=email.trim().toLowerCase()
    if(typeof id!=='string'||!/^\d+$/.test(id)||!/^[a-z0-9][a-z0-9._+%-]*@[a-z0-9.-]+\.[a-z]{2,}$/.test(email))throw Error('Invalid customer ID or email')
    const token=randomBytes(32).toString('hex')
    db.prepare('INSERT INTO claims(token,customer,email) VALUES(?,?,?)').run(digest(token),'gid://shopify/Customer/'+id,email)
    return email+','+token
   })
   db.exec('COMMIT')
   return ['Email,AE_Xmas26',...rows].join('\n')+'\n'
  }catch(e){db.exec('ROLLBACK');throw e}
 }
 // Add invitations by token digest so the token itself never reaches the server's settings or logs.
 // Existing rows are never touched, so restarting cannot reopen a claimed invitation.
 function seed(entries){
  if(!Array.isArray(entries))throw Error('Invalid seed')
  db.exec('BEGIN IMMEDIATE')
  try{
   for(let {digest:d,id,email} of entries){
    email=String(email).trim().toLowerCase()
    if(!/^[0-9a-f]{64}$/.test(d)||typeof id!=='string'||!/^\d+$/.test(id)||!/^[a-z0-9][a-z0-9._+%-]*@[a-z0-9.-]+\.[a-z]{2,}$/.test(email))throw Error('Invalid seed entry')
    db.prepare('INSERT OR IGNORE INTO claims(token,customer,email) VALUES(?,?,?)').run(d,'gid://shopify/Customer/'+id,email)
   }
   db.exec('COMMIT')
  }catch(e){db.exec('ROLLBACK');throw e}
 }
 // Operator action after reconciling with Shopify: reopen a reviewed claim that never produced a card.
 function reopen(digests){
  if(!Array.isArray(digests)||digests.some(d=>!/^[0-9a-f]{64}$/.test(d)))throw Error('Invalid reopen list')
  let n=0
  for(const d of digests)n+=db.prepare("UPDATE claims SET state='ready',updated=CURRENT_TIMESTAMP WHERE token=? AND state='review' AND card IS NULL").run(d).changes
  return Number(n)
 }
 async function claim(t,api){
  const row=find(t)
  if(!row||row.state!=='ready')return
  // Commit the reservation before contacting Shopify. Never retry ambiguous writes.
  if(!db.prepare("UPDATE claims SET state='issuing',updated=CURRENT_TIMESTAMP WHERE token=? AND state='ready'").run(row.token).changes)return
  try{
   await api.verify(row)
   const card=await api.create(row)
   db.prepare("UPDATE claims SET card=?,state='notifying',updated=CURRENT_TIMESTAMP WHERE token=?").run(card,row.token)
   await api.notify(card)
   db.prepare("UPDATE claims SET state='sent',updated=CURRENT_TIMESTAMP WHERE token=?").run(row.token)
  }catch{
   db.prepare("UPDATE claims SET state='review',updated=CURRENT_TIMESTAMP WHERE token=?").run(row.token)
   console.error('Review Shopify before any retry. Christmas reference',row.token.slice(0,16))
  }
 }
 // Unclaimed invitations whose link can be recreated from the ledger secret.
 const pending=()=>db.prepare("SELECT customer,email,token FROM claims WHERE state='ready'").all().map(r=>({email:r.email,link:linkToken(r.customer),token:r.token})).filter(r=>digest(r.link)===r.token).map(({email,link})=>({email,link}))
 return {find,invite,seed,reopen,inviteMembers,linkToken,count,pending,claim,close:()=>db.close()}
}
// key is a permanent Admin API token (legacy custom app) or {id,secret} for a Dev Dashboard app.
export function shopify(shop,key,request=fetch){
 const client=typeof key==='object'&&key!==null
 if(!/^[a-z0-9-]+\.myshopify\.com$/.test(shop)||!(client?key.id&&key.secret:key))throw Error('Missing Shopify configuration')
 let cached='',expires=0,pending=null
 // Client credentials tokens last 24 hours. Reuse one until five minutes before expiry.
 async function token(){
  if(!client)return key
  if(cached&&Date.now()<expires)return cached
  pending||=(async()=>{
   const res=await request('https://'+shop+'/admin/oauth/access_token',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({grant_type:'client_credentials',client_id:key.id,client_secret:key.secret}).toString()})
   if(!res.ok)throw Error('Shopify token failure')
   const {access_token,expires_in}=await res.json()
   if(!access_token)throw Error('Shopify token missing')
   cached=access_token
   expires=Date.now()+Math.max(0,(Number(expires_in)||0)-300)*1000
   return cached
  })().finally(()=>{pending=null})
  return pending
 }
 async function gql(query,variables){
  const access=await token()
  const res=await request('https://'+shop+'/admin/api/2026-10/graphql.json',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
   headers:{'Content-Type':'application/json','X-Shopify-Access-Token':access},body:JSON.stringify({query,variables})})
  if(!res.ok)throw Error('Shopify HTTP failure')
  const {data,errors}=await res.json()
  if(errors?.length||!data)throw Error('GraphQL error')
  return data
 }
 return {
  // Read every member of a customer segment query: numeric customer ID and default email only.
  async segment(query,limit=5000){
   const members=[]
   let after=null
   for(;;){
    const {customerSegmentMembers:c}=await gql('query Members($q:String!,$after:String){customerSegmentMembers(first:250,query:$q,after:$after){totalCount edges{node{id defaultEmailAddress{emailAddress}}} pageInfo{hasNextPage endCursor}}}',{q:query,after})
    if(c.totalCount>limit)throw Error('Segment larger than limit')
    for(const {node} of c.edges)members.push({id:String(node.id).split('/').at(-1),email:node.defaultEmailAddress?.emailAddress||''})
    if(!c.pageInfo.hasNextPage)return members
    after=c.pageInfo.endCursor
   }
  },
  async verify(row){
   const {shop,customer}=await gql('query Verify($id:ID!){shop{currencyCode} customer(id:$id){defaultEmailAddress{emailAddress}}}',{id:row.customer})
   if(shop.currencyCode!=='GBP'||customer?.defaultEmailAddress?.emailAddress?.toLowerCase()!==row.email)throw Error('Mismatch')
  },
  async create(row){
   const {giftCardCreate:r}=await gql('mutation Issue($input:GiftCardCreateInput!){giftCardCreate(input:$input){giftCard{id} userErrors{message}}}',{input:{customerId:row.customer,initialAmount:{amount:'10.00',currencyCode:'GBP'},note:'AE Christmas 2026 '+row.token.slice(0,16)}})
   if(r.userErrors.length||!r.giftCard?.id)throw Error('Creation failed')
   return r.giftCard.id
  },
  async notify(id){
   const {giftCardSendNotificationToCustomer:r}=await gql('mutation Notify($id:ID!){giftCardSendNotificationToCustomer(id:$id){giftCard{id} userErrors{message}}}',{id})
   if(r.userErrors.length||r.giftCard?.id!==id)throw Error('Notification failed')
  }
 }
}

// Write each customer's claim link onto their Klaviyo profile as a custom property. Setting a
// property is repeatable, so rate-limited or failed calls are retried. Returns counts only.
export async function klaviyoSync(key,property,entries,origin,request=fetch,wait=ms=>new Promise(r=>setTimeout(r,ms))){
 if(!key||!/^[A-Za-z0-9_]{1,40}$/.test(property)||!/^https:\/\/[a-z0-9.-]+$/.test(origin))throw Error('Missing Klaviyo configuration')
 let updated=0,created=0,failed=0
 for(const {email,link} of entries){
  let done=false
  for(let attempt=0;attempt<5&&!done;attempt++){
   let res
   try{
    res=await request('https://a.klaviyo.com/api/profile-import',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
     headers:{Authorization:'Klaviyo-API-Key '+key,accept:'application/vnd.api+json','content-type':'application/vnd.api+json',revision:'2026-10-15'},
     body:JSON.stringify({data:{type:'profile',attributes:{email,properties:{[property]:origin+'/claim/'+link}}}})})
   }catch{await wait(1000*(attempt+1));continue}
   if(res.status===200){updated++;done=true}
   else if(res.status===201){created++;done=true}
   else if(res.status===401||res.status===403)throw Error('Klaviyo rejected the API key (HTTP '+res.status+')')
   else if(res.status===429||res.status>=500)await wait(Math.min(30,Number(res.headers.get('retry-after'))||attempt+1)*1000)
   else break
  }
  if(!done)failed++
  await wait(90)
 }
 return {updated,created,failed,total:entries.length}
}
