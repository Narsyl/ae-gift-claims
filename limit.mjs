// Single instance, rolling minute. Bound memory even for random link requests.
export function limiter(){
 const recent=new Map()
 const global=[]
 return (token,now=Date.now())=>{
  const cutoff=now-60000
  while(global.length && global[0]<=cutoff)global.shift()
  if(global.length>=120)return false
  for(const [key,times] of recent)if(times.at(-1)<=cutoff)recent.delete(key)
  const times=(recent.get(token)||[]).filter(t=>t>cutoff)
  if(times.length>=5)return false
  times.push(now)
  global.push(now)
  recent.set(token,times)
  return true
 }
}
