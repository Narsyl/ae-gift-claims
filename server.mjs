import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {createServer} from 'node:http'
import {ledger,shopify,klaviyoSync} from './claims.mjs'
import {page} from './page.mjs'
import {limiter} from './limit.mjs'
const allow=limiter()
process.umask(0o077)
const env=process.env, mode=process.argv[2]||env.CLAIM_MODE||'demo'
if(!['invite','live','demo'].includes(mode))throw Error('Choose invite, demo or live')
const demo=mode==='demo',port=Number(env.PORT||3030)
if(!demo&&!env.DB_PATH?.startsWith('/'))throw Error('Set DB_PATH on persistent disk')
if(mode==='live'&&!existsSync(env.DB_PATH)&&!env.SEED_INVITES)throw Error('Invitation database missing')
const db=ledger(demo?':memory:':env.DB_PATH)
if(mode==='live'&&env.SEED_INVITES)db.seed(JSON.parse(env.SEED_INVITES))
if(mode==='live'&&env.REOPEN_REVIEW)console.log('reopened',db.reopen(JSON.parse(env.REOPEN_REVIEW)))
if(mode==='invite'){
 const output=process.argv[4]
 if(!output||existsSync(output))throw Error('Specify a new private CSV output path')
 const entries=JSON.parse(readFileSync(process.argv[3],'utf8'))
 writeFileSync(output,db.invite(entries),{flag:'wx'})
 db.close()
 process.exit(0)
}
const origin=env.PUBLIC_ORIGIN||(demo?(env.RAILWAY_PUBLIC_DOMAIN?'https://'+env.RAILWAY_PUBLIC_DOMAIN:'http://127.0.0.1:'+port):'')
if(!demo&&env.RAILWAY_SERVICE_ID&&(!env.RAILWAY_VOLUME_MOUNT_PATH||env.DB_PATH!==env.RAILWAY_VOLUME_MOUNT_PATH+'/christmas.sqlite'))throw Error('Persistent claim volume required')
if(!demo&&(env.ALLOW_ISSUE!=='CHRISTMAS_10_GBP'||!/^https:\/\/[a-z0-9.-]+$/.test(origin)))throw Error('Live issuance disabled or missing HTTPS origin')
const api=demo?{verify:async()=>{},create:async()=>'simulated',notify:async()=>{}}:shopify(env.SHOP,env.SHOPIFY_CLIENT_ID||env.SHOPIFY_CLIENT_SECRET?{id:env.SHOPIFY_CLIENT_ID,secret:env.SHOPIFY_CLIENT_SECRET}:env.SHOPIFY_TOKEN)

createServer(async(req,res)=>{
 res.setHeader('Cache-Control','private, no-store')
 res.setHeader('Referrer-Policy','same-origin')
 res.setHeader('X-Robots-Tag','noindex, nofollow')
 res.setHeader('Content-Security-Policy',"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
 try{
  const path=req.url.split('?')[0]
  if(path==='/healthz'&&req.method==='GET')return res.writeHead(200).end('ok')
  if(/^\/assets\/((gift|logo)\.png|hero\.jpg)$/.test(path)){
   res.setHeader('Content-Type',path.endsWith('.jpg')?'image/jpeg':'image/png')
   return res.end(readFileSync(new URL('.'+path,import.meta.url)))
  }
  if(demo&&['/','/confirmed'].includes(path)){
   res.setHeader('Content-Type','text/html; charset=utf-8')
   if(req.method==='POST'&&path==='/'){
    if(req.headers.origin!==origin)return res.writeHead(403).end()
    if(!allow('preview'))return res.writeHead(429,{'Retry-After':'60'}).end('Please try again in a minute.')
    return res.writeHead(303,{Location:'/confirmed'}).end()
   }
   if(!['GET','HEAD'].includes(req.method))return res.writeHead(405).end()
   return res.end(page(path==='/'?'ready':'sent','alex@example.com',true))
  }
  res.setHeader('Content-Type','text/html; charset=utf-8')
  const token=path.match(/^\/claim\/([0-9a-f]{64})$/)?.[1]
  if(req.method==='POST'){
   if(req.headers.origin!==origin)return res.writeHead(403).end()
   if(!allow(token||'invalid'))return res.writeHead(429,{'Retry-After':'60'}).end('Please wait one minute before trying again.')
  }
  if(!token||!db.find(token))return res.writeHead(404).end(page('invalid','',demo))
  if(req.method==='POST'){
   await db.claim(token,api)
   return res.writeHead(303,{Location:path}).end()
  }
  if(!['GET','HEAD'].includes(req.method))return res.writeHead(405).end()
  const {state,email}=db.find(token)
  res.end(page(['sent','ready'].includes(state)?state:'pending',email,demo))
 }catch{res.writeHead(503).end('Please contact Ancient Extracts for help.')}
}).listen(port,env.HOST||'127.0.0.1',()=>console.log(mode,origin))
// One-off operator task: invite every member of a Shopify customer segment, up to a fixed cap.
// Logs counts only. Clear INVITE_SEGMENT afterwards.
if(mode==='live'&&env.INVITE_SEGMENT){
 const max=Number(env.MAX_INVITES)
 api.segment(env.INVITE_SEGMENT,max).then(m=>console.log('invited',JSON.stringify(db.inviteMembers(m,max))),e=>console.error('Invitation task failed:',e.message))
}

// One-off operator task: put every unclaimed customer's link on their Klaviyo profile.
// Logs counts only. Clear KLAVIYO_SYNC afterwards.
if(mode==='live'&&env.KLAVIYO_SYNC){
 klaviyoSync(env.KLAVIYO_API_KEY,env.KLAVIYO_SYNC,db.pending(),origin).then(r=>console.log('klaviyo',JSON.stringify(r)),e=>console.error('Klaviyo sync failed:',e.message))
}
