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
