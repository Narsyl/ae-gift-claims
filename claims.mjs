import {DatabaseSync} from 'node:sqlite'
import {createHash,randomBytes} from 'node:crypto'
const digest=t=>createHash('sha256').update(t).digest('hex')
export function ledger(path){
 const db=new DatabaseSync(path)
 db.exec(`PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS claims(
 token TEXT PRIMARY KEY, customer TEXT UNIQUE, email TEXT UNIQUE,
 state TEXT DEFAULT 'ready', card TEXT UNIQUE, updated TEXT DEFAULT CURRENT_TIMESTAMP)`)
 const find=t=>db.prepare('SELECT * FROM claims WHERE token=?').get(digest(t))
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
 return {find,invite,claim,close:()=>db.close()}
}
export function shopify(shop,key,request=fetch){
 if(!/^[a-z0-9-]+\.myshopify\.com$/.test(shop)||!key)throw Error('Missing Shopify configuration')
 async function gql(query,variables){
  const res=await request('https://'+shop+'/admin/api/2026-10/graphql.json',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
   headers:{'Content-Type':'application/json','X-Shopify-Access-Token':key},body:JSON.stringify({query,variables})})
  if(!res.ok)throw Error('Shopify HTTP failure')
  const {data,errors}=await res.json()
  if(errors?.length||!data)throw Error('GraphQL error')
  return data
 }
 return {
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
