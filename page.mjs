export function page(state,email='',demo=false){
 const [title,copy,action,hint]=({
 ready:['Your Christmas gift','We’ll send your £10 gift card to','Email my £10 gift card','One gift card per invited customer.<br>No purchase needed to claim.'],
 sent:['Check your inbox','We’ve sent your £10 gift card to','Shop Ancient Extracts','Enter the gift card code at checkout.<br>Keep the email for any leftover balance.'],
 invalid:['Check your link','Please open the original invitation in your Christmas email.','','If you need help, reply to your invitation.'],
 pending:['We’re checking your gift','Please check your inbox before trying again.','','If your code hasn’t arrived, reply to your invitation so we can help.']
 })[state];
 const mask=email?email[0]+'••••@'+email.split('@')[1]:'';
 return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | Ancient Extracts</title>
<style>
body{margin:0;text-align:center;background:#fff6e6;color:#391f19;font:18px/26px Arial,sans-serif}
header{background:#103c30;padding:16px}img{display:block;margin:auto}
main{max-width:390px;margin:auto;padding:44px 0}
.card{width:77.44%;border-radius:12px;box-shadow:0 7px 16px #391f1938}
h1{font:italic clamp(32px,10vw,41px)/54px Georgia,serif;color:#701427;letter-spacing:-1.6px;margin:35px 0 24px}
p{margin:0 24px;overflow-wrap:anywhere}strong{display:block;margin-top:7px}
button,.shop{display:block;width:86%;border:0;border-radius:40px;background:#103c30;color:#fff6e6;margin:30px auto;padding:0;font:bold 20px/68px Arial;text-decoration:none;cursor:pointer}
button:hover,.shop:hover{background:#701427}.hint{font-size:16px;line-height:24px;margin-top:30px}
aside{background:#701427;color:white;font-size:14px;padding:5px}
</style></head><body><header><img width="150" src="/assets/logo.png" alt="Ancient Extracts"></header>
${demo?'<aside>Preview only · No gift card or email will be sent</aside>':''}
<main><img class="card" src="/assets/gift.png" alt="£10 Ancient Extracts gift card">
<h1>${title}</h1><p>${copy}<strong>${mask}</strong></p>
${state==='ready'?'<form method="post"><button type="submit">'+action+'</button></form>':state==='sent'?'<a class="shop" href="https://ancientextracts.co.uk/">'+action+'</a>':''}
<p class="hint">${hint}</p></main></body></html>`
}
