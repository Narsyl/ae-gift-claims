import test from 'node:test'
import assert from 'node:assert/strict'
import {ledger,shopify} from './claims.mjs'
const user={id:'1',email:'alex@example.com'}
for(const fail of ['none','currency','email','create','notify','timeout']){
 test(fail,async()=>{
  const db=ledger(':memory:')
  const token=db.invite([user]).trim().split(',').at(-1)
  assert.throws(()=>db.invite([user]))
  let issued=0,sent=0
  const api=shopify('example.myshopify.com','fake',async(url,options)=>{
   const {query,variables}=JSON.parse(options.body)
   const ok=data=>Response.json({data})
   if(query.includes('Verify'))return ok({shop:{currencyCode:fail==='currency'?'USD':'GBP'},customer:{defaultEmailAddress:{emailAddress:fail==='email'?'other':user.email}}})
   if(query.includes('Issue')){
    assert.deepEqual(variables.input.initialAmount,{amount:'10.00',currencyCode:'GBP'})
    issued++
    if(fail==='timeout')throw Error()
    return ok({giftCardCreate:{giftCard:{id:'card'},userErrors:fail==='create'?[{}]:[]}})
   }
   sent++
   return ok({giftCardSendNotificationToCustomer:{giftCard:{id:'card'},userErrors:fail==='notify'?[{}]:[]}})
  })
  await db.claim('unknown',api)
  assert.equal(issued,0)
  await Promise.all(Array.from({length:20},()=>db.claim(token,api)))
  await db.claim(token,api)
  assert.equal(issued,['currency','email'].includes(fail)?0:1)
  assert.equal(sent,['none','notify'].includes(fail)?1:0)
  assert.equal(db.find(token).state,fail==='none'?'sent':'review')
  if(fail==='notify')assert.equal(db.find(token).card,'card')
  db.close()
 })
}
import {limiter} from './limit.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
test('rolling limits across links and per link',()=>{
 const allow=limiter()
 for(let i=0;i<5;i++)assert.ok(allow('one',0))
 assert.equal(allow('one',59999),false)
 for(let i=0;i<115;i++)assert.ok(allow(String(i),1))
 assert.equal(allow('two',59999),false)
 assert.ok(allow('one',60000))
})
test('reopening the ledger cannot issue a duplicate',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'ae-'))
 const path=join(dir,'claims.sqlite')
 let calls=0
 const api={verify:async()=>{},create:async()=>{calls++;return 'mock'},notify:async()=>{}}
 let db=ledger(path)
 try{
  const t=db.invite([user]).trim().split(',').at(-1)
  await db.claim(t,api)
  db.close()
  db=ledger(path)
  await db.claim(t,api)
  assert.equal(calls,1)
  assert.equal(db.find(t).state,'sent')
 }finally{db.close();rmSync(dir,{recursive:true})}
})
test('client credentials token is fetched once and reused',async()=>{
 const db=ledger(':memory:')
 const token=db.invite([user]).trim().split(',').at(-1)
 let grants=0
 const api=shopify('example.myshopify.com',{id:'client',secret:'hidden'},async(url,options)=>{
  if(url.endsWith('/admin/oauth/access_token')){
   grants++
   const form=new URLSearchParams(options.body)
   assert.equal(form.get('grant_type'),'client_credentials')
   assert.equal(form.get('client_id'),'client')
   assert.equal(form.get('client_secret'),'hidden')
   assert.equal(form.has('scope'),false)
   return Response.json({access_token:'day-token',scope:'write_gift_cards',expires_in:86399})
  }
  assert.equal(options.headers['X-Shopify-Access-Token'],'day-token')
  const {query}=JSON.parse(options.body)
  const ok=data=>Response.json({data})
  if(query.includes('Verify'))return ok({shop:{currencyCode:'GBP'},customer:{defaultEmailAddress:{emailAddress:user.email}}})
  if(query.includes('Issue'))return ok({giftCardCreate:{giftCard:{id:'card'},userErrors:[]}})
  return ok({giftCardSendNotificationToCustomer:{giftCard:{id:'card'},userErrors:[]}})
 })
 await db.claim(token,api)
 assert.equal(db.find(token).state,'sent')
 assert.equal(grants,1)
 db.close()
})
test('incomplete or refused client credentials never issue',async()=>{
 assert.throws(()=>shopify('example.myshopify.com',{id:'client',secret:''}))
 const db=ledger(':memory:')
 const token=db.invite([user]).trim().split(',').at(-1)
 let calls=0
 const api=shopify('example.myshopify.com',{id:'client',secret:'wrong'},async url=>{
  if(url.endsWith('/admin/oauth/access_token'))return new Response('',{status:401})
  calls++
  return Response.json({data:{}})
 })
 await db.claim(token,api)
 assert.equal(calls,0)
 assert.equal(db.find(token).state,'review')
 db.close()
})
import {createHash} from 'node:crypto'
test('seeding by digest is idempotent and never reopens a claim',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'ae-'))
 const path=join(dir,'claims.sqlite')
 const secret='a'.repeat(64)
 const entry={digest:createHash('sha256').update(secret).digest('hex'),id:'7',email:'Seed@Example.com'}
 let calls=0
 const api={verify:async()=>{},create:async()=>{calls++;return 'mock'},notify:async()=>{}}
 let db=ledger(path)
 try{
  assert.throws(()=>db.seed([{...entry,digest:'short'}]))
  db.seed([entry])
  assert.equal(db.find(secret).email,'seed@example.com')
  await db.claim(secret,api)
  db.close()
  db=ledger(path)
  db.seed([entry])
  assert.equal(db.find(secret).state,'sent')
  await db.claim(secret,api)
  assert.equal(calls,1)
 }finally{db.close();rmSync(dir,{recursive:true})}
})
test('reopen only touches reviewed claims without a card',async()=>{
 const db=ledger(':memory:')
 const d=t=>createHash('sha256').update(t).digest('hex')
 const [a,b,c]=db.invite([{id:'1',email:'a@example.com'},{id:'2',email:'b@example.com'},{id:'3',email:'c@example.com'}]).trim().split('\n').slice(1).map(l=>l.split(',')[1])
 await db.claim(a,{verify:async()=>{throw Error()},create:async()=>'x',notify:async()=>{}})
 await db.claim(b,{verify:async()=>{},create:async()=>'card-b',notify:async()=>{throw Error()}})
 await db.claim(c,{verify:async()=>{},create:async()=>'card-c',notify:async()=>{}})
 assert.equal(db.reopen([d(a),d(b),d(c)]),1)
 assert.equal(db.find(a).state,'ready')
 assert.equal(db.find(b).state,'review')
 assert.equal(db.find(c).state,'sent')
 assert.throws(()=>db.reopen(['bad']))
 db.close()
})
